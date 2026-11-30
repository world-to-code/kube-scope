// Package buffer implements an in-memory ring buffer with drop-oldest
// backpressure for the KubeScope agent's two-stream delivery pipeline.
//
// Design goals:
//   - Fixed capacity: memory is bounded at construction time.
//   - Drop-oldest: when the buffer is full, Push evicts the oldest entry so
//     the writer is never blocked.  This is the preferred trade-off for an
//     observability agent — losing old data under sustained backpressure is
//     better than stalling the informer loop.
//   - FIFO ordering: entries are retrieved in the order they were inserted.
//   - Concurrent safe: all exported methods acquire a mutex; the buffer may be
//     shared by many informer goroutines and one shipper goroutine.
//
// Usage:
//
//	buf := buffer.New[Record](10_000)
//	buf.Push(rec)              // always returns immediately
//	batch := buf.Drain()       // take everything for the next gRPC flush
//	entry, ok := buf.Pop()     // take one entry
package buffer

import "sync"

// RingBuffer is a fixed-capacity FIFO queue backed by a circular array.
//
// When the buffer is full, Push evicts the oldest entry (drop-oldest
// backpressure) and returns dropped=true.  Pop and Drain never block.
//
// The zero value is not usable; always construct with New.
type RingBuffer[T any] struct {
	data  []T
	head  int // read position (oldest entry)
	tail  int // write position (next slot to fill)
	count int // current number of entries
	cap_  int // maximum capacity (immutable after construction)
	mu    sync.Mutex
}

// New creates a RingBuffer with the given capacity.
// Panics if capacity is ≤ 0.
func New[T any](capacity int) *RingBuffer[T] {
	if capacity <= 0 {
		panic("buffer: capacity must be > 0")
	}
	return &RingBuffer[T]{
		data: make([]T, capacity),
		cap_: capacity,
	}
}

// Push adds item to the buffer.
//
// If the buffer is at capacity the oldest entry is silently evicted first
// (drop-oldest backpressure); in that case dropped is true.  Push never
// blocks.
func (r *RingBuffer[T]) Push(item T) (dropped bool) {
	r.mu.Lock()
	defer r.mu.Unlock()

	if r.count == r.cap_ {
		// Evict the oldest entry by advancing the read position past it.
		var zero T
		r.data[r.head] = zero // release reference for GC
		r.head = (r.head + 1) % r.cap_
		r.count--
		dropped = true
	}

	r.data[r.tail] = item
	r.tail = (r.tail + 1) % r.cap_
	r.count++
	return dropped
}

// Pop removes and returns the oldest entry from the buffer.
// Returns (zero, false) when the buffer is empty.
func (r *RingBuffer[T]) Pop() (T, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()

	if r.count == 0 {
		var zero T
		return zero, false
	}

	item := r.data[r.head]
	var zero T
	r.data[r.head] = zero // release reference for GC
	r.head = (r.head + 1) % r.cap_
	r.count--
	return item, true
}

// Drain removes and returns all entries in FIFO order.
// Returns nil when the buffer is empty.
// After Drain the buffer is empty and ready for new entries.
func (r *RingBuffer[T]) Drain() []T {
	r.mu.Lock()
	defer r.mu.Unlock()

	if r.count == 0 {
		return nil
	}

	items := make([]T, r.count)
	for i := range items {
		items[i] = r.data[(r.head+i)%r.cap_]
		var zero T
		r.data[(r.head+i)%r.cap_] = zero // release references for GC
	}

	// Reset to the initial empty state.
	r.head = 0
	r.tail = 0
	r.count = 0
	return items
}

// DrainN removes and returns at most n entries in FIFO order.
// Returns nil when the buffer is empty.  Useful for bounded batch flushes.
func (r *RingBuffer[T]) DrainN(n int) []T {
	r.mu.Lock()
	defer r.mu.Unlock()

	if r.count == 0 || n <= 0 {
		return nil
	}

	take := r.count
	if n < take {
		take = n
	}

	items := make([]T, take)
	for i := range items {
		items[i] = r.data[(r.head+i)%r.cap_]
		var zero T
		r.data[(r.head+i)%r.cap_] = zero
	}

	r.head = (r.head + take) % r.cap_
	r.count -= take

	// Reset head/tail to 0 when buffer becomes empty to keep offsets small.
	if r.count == 0 {
		r.head = 0
		r.tail = 0
	}
	return items
}

// Len returns the current number of entries in the buffer.
func (r *RingBuffer[T]) Len() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.count
}

// Cap returns the fixed maximum capacity of the buffer.
// Cap is safe to call without holding the mutex because it is immutable.
func (r *RingBuffer[T]) Cap() int {
	return r.cap_
}
