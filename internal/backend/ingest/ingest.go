// Package ingest 는 에이전트의 gRPC 스트림을 받아 저장소에 쓴다.
//
// 전송 형식은 에이전트의 transport 패키지가 정한다: 메시지 하나가 flusher.Batch 의 JSON 이고,
// 배치를 저장한 뒤에만 ack 를 보낸다. 저장에 실패하면 스트림을 오류로 끝내고, 에이전트가 다시 연결해 같은 배치를 보낸다.
// 저장이 멱등이라 다시 받아도 행이 늘지 않는다.
package ingest

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"strings"
	"time"

	"github.com/prometheus/client_golang/prometheus"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/wrapperspb"

	"github.com/world-to-code/kube-scope/internal/agent/flusher"
	"github.com/world-to-code/kube-scope/internal/agent/normalizer"
	"github.com/world-to-code/kube-scope/internal/agent/transport"
	"github.com/world-to-code/kube-scope/internal/backend/store"
)

// Writer 는 수신 경로가 저장소에 요구하는 것이다.
type Writer interface {
	Write(ctx context.Context, events []normalizer.RuntimeEvent, obs []normalizer.ResourceObservation) (store.Counts, error)
	// Reconcile 은 살아 있는 목록에 없는 리소스를 삭제로 기록하고 그 수를 돌려준다.
	Reconcile(ctx context.Context, cluster string, takenAt time.Time, kinds, uids []string) (int64, error)
	WriteCatalog(ctx context.Context, c flusher.Catalog) error
	WritePodUsage(ctx context.Context, cluster string, items []flusher.PodUsage) error
}

// Metrics 는 수신 경로의 계측이다.
type Metrics struct {
	Batches  *prometheus.CounterVec // result: ok | bad_payload | store_error
	Records  *prometheus.CounterVec // stream: event | observation, result: stored | duplicate
	Duration prometheus.Histogram
	Streams  prometheus.Gauge
	Rejected prometheus.Counter // 인증 실패
}

// NewMetrics 는 계측을 만들어 reg 에 등록한다.
func NewMetrics(reg prometheus.Registerer) *Metrics {
	m := &Metrics{
		Batches:  prometheus.NewCounterVec(prometheus.CounterOpts{Name: "kubescope_ingest_batches_total", Help: "받은 배치 수"}, []string{"result"}),
		Records:  prometheus.NewCounterVec(prometheus.CounterOpts{Name: "kubescope_ingest_records_total", Help: "받은 레코드 수"}, []string{"stream", "result"}),
		Duration: prometheus.NewHistogram(prometheus.HistogramOpts{Name: "kubescope_ingest_write_seconds", Help: "배치 하나를 저장하는 데 걸린 시간", Buckets: prometheus.ExponentialBuckets(0.002, 2.5, 9)}),
		Streams:  prometheus.NewGauge(prometheus.GaugeOpts{Name: "kubescope_ingest_streams", Help: "연결된 에이전트 스트림 수"}),
		Rejected: prometheus.NewCounter(prometheus.CounterOpts{Name: "kubescope_ingest_rejected_total", Help: "인증에 실패한 스트림 수"}),
	}
	reg.MustRegister(m.Batches, m.Records, m.Duration, m.Streams, m.Rejected)
	return m
}

// Server 는 transport.IngestServiceServer 구현이다.
type Server struct {
	store   Writer
	apiKey  string
	metrics *Metrics
	log     *slog.Logger
	// WriteTimeout 은 배치 하나를 저장하는 데 주는 시간이다.
	WriteTimeout time.Duration
	// OnNodeUsage 는 클러스터마다 노드 사용량 표본을 받는다 (저장하지 않고 최신 값만 쓴다). nil 이면 버린다.
	OnNodeUsage func(cluster string, items []flusher.NodeUsage)
	// Local 은 apiKey 로 들어온 agent 의 클러스터다. 기본은 "default".
	Local string
	// Keys 는 다른 클러스터의 키를 찾는다. nil 이면 apiKey 만 받는다.
	Keys Keys
	// Recheck 는 다른 클러스터의 키를 다시 확인하는 간격이다. 거둔 키의 스트림을 이 안에 끊는다.
	Recheck time.Duration
}

// Keys 는 키로 클러스터를 찾는다. 없거나 거둔 키면 store.ErrNotFound 다.
type Keys interface {
	ClusterByKey(ctx context.Context, key string) (string, error)
}

// New 는 수신 서버를 만든다. apiKey 가 비어 있으면 만들지 않는다: 인증 없는 수신은 허용하지 않는다.
func New(w Writer, apiKey string, m *Metrics, log *slog.Logger) (*Server, error) {
	if strings.TrimSpace(apiKey) == "" {
		return nil, errors.New("수신 API 키가 비어 있다")
	}
	return &Server{store: w, apiKey: apiKey, metrics: m, log: log, WriteTimeout: 20 * time.Second, Local: "default", Recheck: time.Minute}, nil
}

var _ transport.IngestServiceServer = (*Server)(nil)

// StreamRecords 는 스트림 하나를 끝까지 처리한다.
func (s *Server) StreamRecords(stream transport.IngestService_StreamRecordsServer) error {
	ctx := stream.Context()
	key, cluster, ok := s.authorize(ctx)
	if !ok {
		s.metrics.Rejected.Inc()
		return status.Error(codes.Unauthenticated, "invalid api key")
	}
	s.metrics.Streams.Inc()
	defer s.metrics.Streams.Dec()
	log := s.log.With("cluster", cluster)
	log.Info("에이전트 연결")
	// 받기는 따로 돌린다. 오가는 것이 없는 스트림에서도 거둔 키를 알아채 끊기 위해서다.
	type received struct {
		msg *wrapperspb.BytesValue
		err error
	}
	in := make(chan received)
	done := make(chan struct{})
	defer close(done)
	go func() {
		for {
			msg, err := stream.Recv()
			select {
			case in <- received{msg, err}:
			case <-done:
				return
			}
			if err != nil {
				return
			}
		}
	}()
	// 다른 클러스터의 키는 거둘 수 있다. 자기 클러스터(INGEST_API_KEY)는 다시 확인하지 않는다.
	var recheck <-chan time.Time
	if cluster != s.Local {
		t := time.NewTicker(max(s.Recheck, 10*time.Millisecond))
		defer t.Stop()
		recheck = t.C
	}
	for {
		var r received
		select {
		case <-recheck:
			got, err := s.Keys.ClusterByKey(ctx, key)
			if err != nil && !errors.Is(err, store.ErrNotFound) {
				log.Warn("키 다시 확인 실패", "error", err)
				continue // 저장소가 잠깐 안 될 때 연결을 끊지 않는다. 다음에 다시 확인한다.
			}
			if err != nil || got != cluster {
				s.metrics.Rejected.Inc()
				log.Info("거둔 키의 연결을 끊음")
				return status.Error(codes.Unauthenticated, "api key revoked")
			}
			continue
		case r = <-in:
		}
		if errors.Is(r.err, io.EOF) {
			log.Info("에이전트 연결 종료")
			return nil
		}
		if r.err != nil {
			if status.Code(r.err) != codes.Canceled {
				s.log.Warn("스트림 수신 오류", "error", r.err)
			}
			return r.err
		}
		if err := s.handle(ctx, cluster, r.msg.GetValue()); err != nil {
			return err
		}
		if err := stream.Send(wrapperspb.Bytes([]byte("ack"))); err != nil {
			return err
		}
	}
}

// handle 은 배치 하나를 저장한다. 배치 안의 클러스터는 믿지 않고, 키로 정한 cluster 로 덮어쓴다.
func (s *Server) handle(ctx context.Context, cluster string, payload []byte) error {
	var batch flusher.Batch
	if err := json.Unmarshal(payload, &batch); err != nil {
		// 형식이 틀린 배치는 다시 보내도 틀리다. 스트림을 끊으면 에이전트가 같은 배치를 끝없이 다시 보내므로
		// 버리고 ack 한다. 지표와 로그에 남는다.
		s.metrics.Batches.WithLabelValues("bad_payload").Inc()
		s.log.Error("배치 해석 실패, 버림", "error", err, "bytes", len(payload))
		return nil
	}
	if len(batch.NodeUsage) > 0 && s.OnNodeUsage != nil {
		s.OnNodeUsage(cluster, batch.NodeUsage)
	}
	batch.ClusterID = cluster
	if batch.Inventory != nil {
		batch.Inventory.ClusterID = cluster
	}
	if batch.Catalog != nil {
		batch.Catalog.ClusterID = cluster
	}
	events := make([]normalizer.RuntimeEvent, 0, len(batch.Records))
	obs := make([]normalizer.ResourceObservation, 0, len(batch.Records))
	for _, r := range batch.Records {
		switch {
		case r.Event != nil && r.Event.IdempotencyKey != "":
			e := *r.Event
			e.ClusterID = cluster
			events = append(events, e)
		case r.Observation != nil && r.Observation.IdempotencyKey != "" && r.Observation.UID != "":
			o := *r.Observation
			o.ClusterID = cluster
			obs = append(obs, o)
		default:
			s.metrics.Records.WithLabelValues("unknown", "dropped").Inc()
		}
	}
	wctx, cancel := context.WithTimeout(ctx, s.WriteTimeout)
	defer cancel()
	start := time.Now()
	n, err := s.store.Write(wctx, events, obs)
	s.metrics.Duration.Observe(time.Since(start).Seconds())
	if err != nil {
		s.metrics.Batches.WithLabelValues("store_error").Inc()
		s.log.Error("배치 저장 실패", "error", err, "events", len(events), "observations", len(obs))
		return status.Error(codes.Unavailable, "store unavailable")
	}
	if inv := batch.Inventory; inv != nil && len(inv.Kinds) > 0 && !inv.TakenAt.IsZero() {
		gone, err := s.store.Reconcile(wctx, inv.ClusterID, inv.TakenAt, inv.Kinds, inv.UIDs)
		if err != nil {
			s.metrics.Batches.WithLabelValues("store_error").Inc()
			s.log.Error("살아 있는 목록 대조 실패", "error", err)
			return status.Error(codes.Unavailable, "store unavailable")
		}
		s.metrics.Records.WithLabelValues("observation", "reconciled_deleted").Add(float64(gone))
		if gone > 0 {
			s.log.Info("목록에 없는 리소스를 삭제로 기록", "count", gone, "live", len(inv.UIDs))
		}
	}
	if c := batch.Catalog; c != nil && !c.ScanAt.IsZero() {
		if err := s.store.WriteCatalog(wctx, *c); err != nil {
			s.metrics.Batches.WithLabelValues("store_error").Inc()
			s.log.Error("전체 목록 저장 실패", "error", err)
			return status.Error(codes.Unavailable, "store unavailable")
		}
	}
	if len(batch.PodUsage) > 0 {
		// 측정값은 빠져도 되므로 스트림을 끊지 않는다. 끊으면 에이전트가 다시 연결하면서 전체 상태를 보낸다.
		if err := s.store.WritePodUsage(wctx, batch.ClusterID, batch.PodUsage); err != nil {
			s.metrics.Records.WithLabelValues("pod_usage", "failed").Add(float64(len(batch.PodUsage)))
			s.log.Error("Pod 사용량 저장 실패", "error", err)
		} else {
			s.metrics.Records.WithLabelValues("pod_usage", "stored").Add(float64(len(batch.PodUsage)))
		}
	}
	s.metrics.Batches.WithLabelValues("ok").Inc()
	s.metrics.Records.WithLabelValues("event", "stored").Add(float64(n.Events))
	s.metrics.Records.WithLabelValues("event", "duplicate").Add(float64(int64(len(events)) - n.Events))
	s.metrics.Records.WithLabelValues("observation", "stored").Add(float64(n.Observations))
	s.metrics.Records.WithLabelValues("observation", "duplicate").Add(float64(int64(len(obs)) - n.Observations))
	return nil
}

// authorize 는 키와 그 키의 클러스터를 돌려준다. apiKey 는 Local, 그 밖은 Keys 에서 찾는다.
func (s *Server) authorize(ctx context.Context) (key, cluster string, ok bool) {
	md, found := metadata.FromIncomingContext(ctx)
	if !found {
		return "", "", false
	}
	for _, v := range md.Get("authorization") {
		got, bearer := strings.CutPrefix(v, "Bearer ")
		if !bearer || got == "" {
			continue
		}
		if subtle.ConstantTimeCompare([]byte(got), []byte(s.apiKey)) == 1 {
			return got, s.Local, true
		}
		if s.Keys != nil {
			id, err := s.Keys.ClusterByKey(ctx, got)
			if err == nil && id != "" && id != s.Local {
				return got, id, true
			}
			if err != nil && !errors.Is(err, store.ErrNotFound) {
				s.log.Warn("클러스터 키 확인 실패", "error", err)
			}
		}
	}
	return "", "", false
}
