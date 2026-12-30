package docker

import (
	"sync"
	"time"
)

// CPU use is the difference between two samples of the container's counters. Asking Docker to take both (stats?stream=false)
// blocks for about two seconds per container, so the daemon asks for one sample (one-shot) and compares it with the one it
// took last time.
const (
	cpuMinGap  = time.Second            // two samples closer than this give a noisy figure
	cpuMaxAge  = 30 * time.Second       // an older sample says nothing about "now"
	cpuFirstIn = 200 * time.Millisecond // how long the very first call for a container measures
)

type cpuSample struct {
	at            time.Time
	total, system uint64
}

type cpuHistory struct {
	mu   sync.Mutex
	seen map[string][2]cpuSample // older, newer
}

// baseline returns the sample to compare cur with: the newest one that is old enough, else the older one. Samples from
// before a restart of the container (its counter went backwards) are not used.
func (h *cpuHistory) baseline(id string, cur cpuSample) (cpuSample, bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	s := h.seen[id]
	usable := func(b cpuSample) bool {
		return !b.at.IsZero() && cur.at.Sub(b.at) <= cpuMaxAge && cur.total >= b.total && cur.system > b.system
	}
	if usable(s[1]) && cur.at.Sub(s[1].at) >= cpuMinGap {
		return s[1], true
	}
	if usable(s[0]) {
		return s[0], true
	}
	if usable(s[1]) && cur.at.Sub(s[1].at) >= cpuFirstIn {
		return s[1], true
	}
	return cpuSample{}, false
}

func (h *cpuHistory) add(id string, cur cpuSample) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if h.seen == nil {
		h.seen = map[string][2]cpuSample{}
	}
	s, known := h.seen[id]
	if !known {
		for k, v := range h.seen { // forget containers nobody has asked about for a while
			if cur.at.Sub(v[1].at) > cpuMaxAge {
				delete(h.seen, k)
			}
		}
	}
	switch {
	case s[1].at.IsZero() || cur.total < s[1].total:
		s = [2]cpuSample{{}, cur}
	case cur.at.Sub(s[1].at) >= cpuMinGap || s[0].at.IsZero():
		s = [2]cpuSample{s[1], cur}
	}
	h.seen[id] = s
}
