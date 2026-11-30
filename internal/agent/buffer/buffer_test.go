package buffer_test

import (
	"sync"
	"sync/atomic"
	"testing"

	"github.com/world-to-code/kube-scope/internal/agent/buffer"
)

// ─────────────────────────────────────────────────────────────────────────────
// Construction
// ─────────────────────────────────────────────────────────────────────────────

func TestNew_PanicsOnZeroCapacity(t *testing.T) {
	t.Parallel()
	defer func() {
		if r := recover(); r == nil {
			t.Fatal("expected panic for zero capacity, got none")
		}
	}()
	buffer.New[int](0)
}

func TestNew_PanicsOnNegativeCapacity(t *testing.T) {
	t.Parallel()
	defer func() {
		if r := recover(); r == nil {
			t.Fatal("expected panic for negative capacity, got none")
		}
	}()
	buffer.New[int](-1)
}

func TestNew_CapAndEmptyLen(t *testing.T) {
	t.Parallel()
	const cap = 5
	buf := buffer.New[int](cap)
	if got := buf.Cap(); got != cap {
		t.Fatalf("Cap() = %d, want %d", got, cap)
	}
	if got := buf.Len(); got != 0 {
		t.Fatalf("Len() after New = %d, want 0", got)
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// Basic enqueue / dequeue
// ─────────────────────────────────────────────────────────────────────────────

func TestPushPop_FIFOOrder(t *testing.T) {
	t.Parallel()
	buf := buffer.New[int](10)

	for i := 0; i < 5; i++ {
		dropped := buf.Push(i)
		if dropped {
			t.Fatalf("Push(%d) unexpectedly reported drop with room in buffer", i)
		}
	}

	if got := buf.Len(); got != 5 {
		t.Fatalf("Len() = %d, want 5", got)
	}

	for i := 0; i < 5; i++ {
		val, ok := buf.Pop()
		if !ok {
			t.Fatalf("Pop() returned ok=false at iteration %d", i)
		}
		if val != i {
			t.Fatalf("Pop() = %d at iteration %d, want %d (FIFO violated)", val, i, i)
		}
	}

	if got := buf.Len(); got != 0 {
		t.Fatalf("Len() after draining = %d, want 0", got)
	}
}

func TestPop_EmptyBuffer(t *testing.T) {
	t.Parallel()
	buf := buffer.New[string](4)
	val, ok := buf.Pop()
	if ok {
		t.Fatal("Pop() on empty buffer should return ok=false")
	}
	if val != "" {
		t.Fatalf("Pop() on empty buffer returned non-zero value %q", val)
	}
}

func TestDrain_EmptyBuffer(t *testing.T) {
	t.Parallel()
	buf := buffer.New[int](4)
	got := buf.Drain()
	if got != nil {
		t.Fatalf("Drain() on empty buffer = %v, want nil", got)
	}
}

func TestDrain_FIFOOrder(t *testing.T) {
	t.Parallel()
	buf := buffer.New[int](8)

	for i := 0; i < 6; i++ {
		buf.Push(i)
	}

	got := buf.Drain()
	if len(got) != 6 {
		t.Fatalf("Drain() returned %d items, want 6", len(got))
	}
	for i, v := range got {
		if v != i {
			t.Fatalf("Drain()[%d] = %d, want %d (FIFO violated)", i, v, i)
		}
	}

	// Buffer must be empty after Drain.
	if l := buf.Len(); l != 0 {
		t.Fatalf("Len() after Drain() = %d, want 0", l)
	}
	if second := buf.Drain(); second != nil {
		t.Fatalf("second Drain() returned %v, want nil", second)
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// Overflow / drop-oldest backpressure
// ─────────────────────────────────────────────────────────────────────────────

func TestPush_DropOldestWhenFull(t *testing.T) {
	t.Parallel()
	const cap = 4
	buf := buffer.New[int](cap)

	// Fill to capacity: 0, 1, 2, 3
	for i := 0; i < cap; i++ {
		buf.Push(i)
	}

	// Push one more — should evict 0 and report dropped=true.
	dropped := buf.Push(4)
	if !dropped {
		t.Fatal("Push() should have reported dropped=true when buffer is full")
	}

	// Length must still be at capacity.
	if l := buf.Len(); l != cap {
		t.Fatalf("Len() = %d after overflow push, want %d", l, cap)
	}

	// Remaining entries must be 1, 2, 3, 4 (0 was evicted).
	want := []int{1, 2, 3, 4}
	got := buf.Drain()
	if len(got) != len(want) {
		t.Fatalf("Drain() returned %d items, want %d", len(got), len(want))
	}
	for i, v := range got {
		if v != want[i] {
			t.Fatalf("Drain()[%d] = %d, want %d", i, v, want[i])
		}
	}
}

func TestPush_MultipleOverflows(t *testing.T) {
	t.Parallel()
	const cap = 3
	buf := buffer.New[int](cap)

	// Push 7 items into a capacity-3 buffer.
	// After all pushes the buffer should hold the 4 newest: 4, 5, 6.
	dropCount := 0
	for i := 0; i < 7; i++ {
		if buf.Push(i) {
			dropCount++
		}
	}

	// First 4 pushes: 0,1,2 fill buffer; push 3 drops 0; push 4 drops 1; … push 6 drops 3.
	// Total drops = 4.
	if dropCount != 4 {
		t.Fatalf("expected 4 drops, got %d", dropCount)
	}

	// Buffer must hold the 3 most-recently-pushed items: 4, 5, 6.
	got := buf.Drain()
	want := []int{4, 5, 6}
	if len(got) != len(want) {
		t.Fatalf("Drain() len = %d, want %d", len(got), len(want))
	}
	for i, v := range got {
		if v != want[i] {
			t.Fatalf("Drain()[%d] = %d, want %d", i, v, want[i])
		}
	}
}

func TestPush_ExactlyFullNoDrop(t *testing.T) {
	t.Parallel()
	const cap = 5
	buf := buffer.New[int](cap)

	for i := 0; i < cap; i++ {
		if dropped := buf.Push(i); dropped {
			t.Fatalf("Push(%d) unexpectedly dropped when buffer not yet full", i)
		}
	}
	if l := buf.Len(); l != cap {
		t.Fatalf("Len() = %d, want %d", l, cap)
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// DrainN
// ─────────────────────────────────────────────────────────────────────────────

func TestDrainN_LessThanCount(t *testing.T) {
	t.Parallel()
	buf := buffer.New[int](10)
	for i := 0; i < 8; i++ {
		buf.Push(i)
	}

	got := buf.DrainN(3)
	if len(got) != 3 {
		t.Fatalf("DrainN(3) returned %d items, want 3", len(got))
	}
	for i, v := range got {
		if v != i {
			t.Fatalf("DrainN[%d] = %d, want %d", i, v, i)
		}
	}
	if l := buf.Len(); l != 5 {
		t.Fatalf("Len() after DrainN(3) = %d, want 5", l)
	}
}

func TestDrainN_MoreThanCount(t *testing.T) {
	t.Parallel()
	buf := buffer.New[int](10)
	for i := 0; i < 4; i++ {
		buf.Push(i)
	}

	got := buf.DrainN(100)
	if len(got) != 4 {
		t.Fatalf("DrainN(100) returned %d items, want 4", len(got))
	}
	if l := buf.Len(); l != 0 {
		t.Fatalf("Len() after full DrainN = %d, want 0", l)
	}
}

func TestDrainN_Zero(t *testing.T) {
	t.Parallel()
	buf := buffer.New[int](5)
	buf.Push(1)
	got := buf.DrainN(0)
	if got != nil {
		t.Fatalf("DrainN(0) = %v, want nil", got)
	}
	if l := buf.Len(); l != 1 {
		t.Fatalf("Len() after DrainN(0) = %d, want 1", l)
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// Wrap-around correctness (head/tail wrap past end of slice)
// ─────────────────────────────────────────────────────────────────────────────

func TestWrapAround_CorrectOrder(t *testing.T) {
	t.Parallel()
	buf := buffer.New[int](4)

	// Fill: [0,1,2,3]
	for i := 0; i < 4; i++ {
		buf.Push(i)
	}
	// Pop 2 → head advances by 2; internal: head=2, tail=0
	buf.Pop()
	buf.Pop()

	// Push 2 more: head=2, tail wraps to 2 (circular)
	buf.Push(10)
	buf.Push(11)
	// Internal layout: [10, 11, 2, 3] with head=2, tail=2 (full)
	// Logical order: 2, 3, 10, 11

	want := []int{2, 3, 10, 11}
	got := buf.Drain()
	if len(got) != len(want) {
		t.Fatalf("Drain() len = %d, want %d", len(got), len(want))
	}
	for i, v := range got {
		if v != want[i] {
			t.Fatalf("Drain()[%d] = %d, want %d (wrap-around order wrong)", i, v, want[i])
		}
	}
}

func TestWrapAround_OverflowAfterPops(t *testing.T) {
	t.Parallel()
	buf := buffer.New[int](3)

	buf.Push(0)
	buf.Push(1)
	buf.Push(2) // full: [0,1,2]
	buf.Pop()   // pop 0; head=1, count=2
	buf.Pop()   // pop 1; head=2, count=1

	// Now push 3 more: 3, 4, 5 — the 5th push (5) overflows.
	buf.Push(3) // head=2 tail=0 count=2 → [3, _, 2]
	buf.Push(4) // head=2 tail=1 count=3 → full [3, 4, 2]
	buf.Push(5) // overflow: evict oldest (2 at head=2). drop 2 → [3, 4, 5]

	want := []int{3, 4, 5}
	got := buf.Drain()
	if len(got) != len(want) {
		t.Fatalf("Drain() len = %d, want %d", len(got), len(want))
	}
	for i, v := range got {
		if v != want[i] {
			t.Fatalf("Drain()[%d] = %d, want %d", i, v, want[i])
		}
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// Capacity-1 edge case
// ─────────────────────────────────────────────────────────────────────────────

func TestCapOne_AlwaysHoldsLatest(t *testing.T) {
	t.Parallel()
	buf := buffer.New[int](1)

	buf.Push(1)
	dropped := buf.Push(2) // evicts 1
	if !dropped {
		t.Fatal("Push on cap=1 full buffer must report dropped=true")
	}
	dropped = buf.Push(3) // evicts 2
	if !dropped {
		t.Fatal("Push on cap=1 full buffer must report dropped=true")
	}

	val, ok := buf.Pop()
	if !ok {
		t.Fatal("Pop() returned ok=false, want true")
	}
	if val != 3 {
		t.Fatalf("Pop() = %d, want 3 (most recent)", val)
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// Struct entries (mimics real Record payload)
// ─────────────────────────────────────────────────────────────────────────────

type record struct {
	id  int
	msg string
}

func TestStructEntries_FIFOAndDrop(t *testing.T) {
	t.Parallel()
	buf := buffer.New[record](3)

	for i := 0; i < 5; i++ {
		buf.Push(record{id: i, msg: "msg"})
	}

	got := buf.Drain()
	if len(got) != 3 {
		t.Fatalf("Drain() len = %d, want 3", len(got))
	}
	// Oldest two (0, 1) dropped; remaining: 2, 3, 4.
	for i, r := range got {
		wantID := i + 2
		if r.id != wantID {
			t.Fatalf("Drain()[%d].id = %d, want %d", i, r.id, wantID)
		}
	}
}

// ─────────────────────────────────────────────────────────────────────────────
// Concurrent safety (data-race detector exercises)
// ─────────────────────────────────────────────────────────────────────────────

// TestConcurrentPushPop runs many goroutines concurrently pushing and popping.
// The test is primarily a data-race detector exercise; with -race it will fail
// immediately if the implementation is not properly synchronized.
func TestConcurrentPushPop(t *testing.T) {
	t.Parallel()
	const (
		goroutines = 16
		ops        = 1000
		capacity   = 256
	)

	buf := buffer.New[int](capacity)
	var wg sync.WaitGroup

	// Writers
	for i := 0; i < goroutines/2; i++ {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			for j := 0; j < ops; j++ {
				buf.Push(id*ops + j)
			}
		}(i)
	}

	// Readers
	for i := 0; i < goroutines/2; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for j := 0; j < ops; j++ {
				buf.Pop() //nolint:errcheck // result not needed here
			}
		}()
	}

	wg.Wait()

	// Post-condition: Len() must be in [0, capacity].
	l := buf.Len()
	if l < 0 || l > capacity {
		t.Fatalf("Len() = %d after concurrent ops, want 0..%d", l, capacity)
	}
}

// TestConcurrentDrain runs writers and a drainer concurrently to exercise
// the Drain path under contention.
func TestConcurrentDrain(t *testing.T) {
	t.Parallel()
	const (
		writers   = 8
		ops       = 2000
		capacity  = 512
	)

	buf := buffer.New[int](capacity)
	var pushed atomic.Int64
	var wg sync.WaitGroup

	for i := 0; i < writers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for j := 0; j < ops; j++ {
				buf.Push(j)
				pushed.Add(1)
			}
		}()
	}

	// Concurrent drainer.
	// Loop until all writers have finished their pushes AND the buffer is empty.
	// Using pushed.Load() >= writers*ops (instead of a fixed byte threshold)
	// prevents a livelock when the buffer capacity is much smaller than total
	// pushes: most items get dropped, so a fixed threshold may never be reached.
	var drained atomic.Int64
	wg.Add(1)
	go func() {
		defer wg.Done()
		for {
			items := buf.Drain()
			drained.Add(int64(len(items)))
			// Exit once all pushes have been attempted and the buffer is empty.
			if pushed.Load() >= int64(writers*ops) && buf.Len() == 0 {
				return
			}
		}
	}()

	wg.Wait()

	// Drain any remainder.
	remaining := buf.Drain()
	_ = remaining

	// No assertions on exact counts — the test exercises the race detector.
	l := buf.Len()
	if l < 0 || l > capacity {
		t.Fatalf("Len() = %d after concurrent drain test, want 0..%d", l, capacity)
	}
}

// TestConcurrentPushDrainN exercises DrainN under concurrent writers.
func TestConcurrentPushDrainN(t *testing.T) {
	t.Parallel()
	const (
		writers  = 4
		ops      = 500
		capacity = 64
		batchSz  = 10
	)

	buf := buffer.New[int](capacity)
	var wg sync.WaitGroup

	for i := 0; i < writers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for j := 0; j < ops; j++ {
				buf.Push(j)
			}
		}()
	}

	wg.Add(1)
	go func() {
		defer wg.Done()
		for i := 0; i < ops; i++ {
			buf.DrainN(batchSz)
		}
	}()

	wg.Wait()

	// Final invariants.
	l := buf.Len()
	if l < 0 || l > capacity {
		t.Fatalf("Len() = %d, want 0..%d", l, capacity)
	}
}

// TestLenCapConsistency verifies Len never exceeds Cap under random-ish load.
func TestLenCapConsistency(t *testing.T) {
	t.Parallel()
	const cap = 7
	buf := buffer.New[int](cap)

	for i := 0; i < 100; i++ {
		buf.Push(i)
		l := buf.Len()
		if l > cap {
			t.Fatalf("Len() = %d exceeds Cap() = %d after %d pushes", l, cap, i+1)
		}
	}
}

// TestPushAfterDrain verifies the buffer is fully reusable after a Drain.
func TestPushAfterDrain(t *testing.T) {
	t.Parallel()
	buf := buffer.New[int](4)

	// First cycle.
	for i := 0; i < 4; i++ {
		buf.Push(i)
	}
	buf.Drain()

	// Second cycle — should behave identically.
	for i := 10; i < 14; i++ {
		buf.Push(i)
	}

	got := buf.Drain()
	want := []int{10, 11, 12, 13}
	if len(got) != len(want) {
		t.Fatalf("second Drain() len = %d, want %d", len(got), len(want))
	}
	for i, v := range got {
		if v != want[i] {
			t.Fatalf("second Drain()[%d] = %d, want %d", i, v, want[i])
		}
	}
}
