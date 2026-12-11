// go-aggregator/cache/cache.go
package cache

import (
	"sync"
	"time"
)

type entry struct {
	value      any
	freshUntil time.Time
	staleUntil time.Time
}

type call struct {
	wg  sync.WaitGroup
	val any
	err error
}

// TTLCache is a thread-safe in-memory cache with per-item expiration,
// request coalescing and stale-on-error fallback.
type TTLCache struct {
	mu       sync.RWMutex
	items    map[string]entry
	inflight map[string]*call
}

func New() *TTLCache {
	c := &TTLCache{
		items:    make(map[string]entry),
		inflight: make(map[string]*call),
	}
	go c.cleanupLoop()
	return c
}

func staleWindow(ttl time.Duration) time.Duration {
	w := ttl * 10
	if w < 30*time.Minute {
		w = 30 * time.Minute
	}
	return w
}

func (c *TTLCache) Get(key string) (any, bool) {
	c.mu.RLock()
	defer c.mu.RUnlock()
	item, ok := c.items[key]
	if !ok || time.Now().After(item.freshUntil) {
		return nil, false
	}
	return item.value, true
}

func (c *TTLCache) Set(key string, value any, ttl time.Duration) {
	now := time.Now()
	c.mu.Lock()
	defer c.mu.Unlock()
	c.items[key] = entry{
		value:      value,
		freshUntil: now.Add(ttl),
		staleUntil: now.Add(staleWindow(ttl)),
	}
}

// Fetch returns a fresh cached value or runs fn (once per key, even under
// concurrent callers). If fn fails, a stale value is returned when available.
func (c *TTLCache) Fetch(key string, ttl time.Duration, fn func() (any, error)) (any, bool, error) {
	c.mu.Lock()
	if e, ok := c.items[key]; ok && time.Now().Before(e.freshUntil) {
		c.mu.Unlock()
		return e.value, false, nil
	}
	if cl, ok := c.inflight[key]; ok {
		c.mu.Unlock()
		cl.wg.Wait()
		if cl.err == nil {
			return cl.val, false, nil
		}
		return c.stale(key, cl.err)
	}
	cl := &call{}
	cl.wg.Add(1)
	c.inflight[key] = cl
	c.mu.Unlock()

	func() {
		defer func() {
			if r := recover(); r != nil {
				cl.err = errPanic
			}
		}()
		cl.val, cl.err = fn()
	}()

	c.mu.Lock()
	delete(c.inflight, key)
	if cl.err == nil {
		now := time.Now()
		c.items[key] = entry{value: cl.val, freshUntil: now.Add(ttl), staleUntil: now.Add(staleWindow(ttl))}
	}
	c.mu.Unlock()
	cl.wg.Done()

	if cl.err != nil {
		return c.stale(key, cl.err)
	}
	return cl.val, false, nil
}

func (c *TTLCache) stale(key string, err error) (any, bool, error) {
	c.mu.RLock()
	defer c.mu.RUnlock()
	if e, ok := c.items[key]; ok && time.Now().Before(e.staleUntil) {
		return e.value, true, nil
	}
	return nil, false, err
}

type panicErr struct{}

func (panicErr) Error() string { return "falha interna ao buscar fonte" }

var errPanic error = panicErr{}

func (c *TTLCache) cleanupLoop() {
	ticker := time.NewTicker(2 * time.Minute)
	defer ticker.Stop()
	for range ticker.C {
		now := time.Now()
		c.mu.Lock()
		for k, v := range c.items {
			if now.After(v.staleUntil) {
				delete(c.items, k)
			}
		}
		c.mu.Unlock()
	}
}
