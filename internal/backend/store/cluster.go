package store

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"regexp"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/world-to-code/kube-scope/internal/backend/access"
)

// ErrClusterExists 는 같은 이름의 클러스터가 이미 있다는 뜻이다.
var ErrClusterExists = errors.New("이미 있는 클러스터")

// ClusterName 은 클러스터 이름의 모양이다 (DNS 레이블, 40자까지).
var ClusterName = regexp.MustCompile(`^[a-z0-9]([a-z0-9-]{0,38}[a-z0-9])?$`)

// Cluster 는 등록한 다른 클러스터다.
type Cluster struct {
	ID        string
	CreatedAt time.Time
	CreatedBy string
	LastSeen  *time.Time
}

func keyHash(key string) []byte {
	h := sha256.Sum256([]byte(key))
	return h[:]
}

// ClusterByKey 는 키의 클러스터다. 없거나 지운 키면 ErrNotFound. 찾으면 마지막으로 본 때를 적는다.
func (s *Store) ClusterByKey(ctx context.Context, key string) (string, error) {
	var id string
	err := s.pool.QueryRow(ctx, `update cluster set last_seen_at = now() where key_hash = $1 returning id`, keyHash(key)).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", ErrNotFound
	}
	if err != nil {
		return "", fmt.Errorf("클러스터 키 확인: %w", err)
	}
	return id, nil
}

// Clusters 는 등록한 클러스터들이다 (이름순).
func (s *Store) Clusters(ctx context.Context) ([]Cluster, error) {
	rows, err := s.pool.Query(ctx, `select id, created_at, created_by, last_seen_at from cluster order by id`)
	if err != nil {
		return nil, fmt.Errorf("클러스터 목록: %w", err)
	}
	var out []Cluster
	var c Cluster
	_, err = pgx.ForEachRow(rows, []any{&c.ID, &c.CreatedAt, &c.CreatedBy, &c.LastSeen}, func() error {
		out = append(out, c)
		return nil
	})
	if err != nil {
		return nil, fmt.Errorf("클러스터 목록: %w", err)
	}
	return out, nil
}

// CreateCluster 는 클러스터를 등록하고 agent 가 쓸 키를 돌려준다. 키는 다시 볼 수 없다. local 은 자기 클러스터의 이름이다.
func (s *Store) CreateCluster(ctx context.Context, who Actor, id, local string) (string, error) {
	if !ClusterName.MatchString(id) || id == local {
		return "", fmt.Errorf("%w: 클러스터 이름은 소문자, 숫자, - 로 40자까지이고 이 클러스터(%s)와 달라야 한다", access.ErrInvalid, local)
	}
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		return "", err
	}
	key := hex.EncodeToString(raw)
	err := pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `insert into cluster (id, key_hash, created_by) values ($1, $2, $3)`, id, keyHash(key), clean(who.Name)); err != nil {
			var pe *pgconn.PgError
			if errors.As(err, &pe) && pe.Code == "23505" {
				return ErrClusterExists
			}
			return fmt.Errorf("클러스터 등록: %w", err)
		}
		return audit(ctx, tx, who, change{action: "cluster.create", target: id}, "allowed")
	})
	if err != nil {
		return "", err
	}
	return key, nil
}

// DeleteCluster 는 클러스터의 키를 지운다. 그 agent 는 더 보낼 수 없다. 받은 기록은 남는다.
func (s *Store) DeleteCluster(ctx context.Context, who Actor, id string) error {
	return pgx.BeginFunc(ctx, s.pool, func(tx pgx.Tx) error {
		tag, err := tx.Exec(ctx, `delete from cluster where id = $1`, id)
		if err != nil {
			return fmt.Errorf("클러스터 지우기: %w", err)
		}
		if tag.RowsAffected() == 0 {
			return ErrNotFound
		}
		return audit(ctx, tx, who, change{action: "cluster.delete", target: id}, "allowed")
	})
}
