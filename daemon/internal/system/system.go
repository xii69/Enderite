// Package system reads real host metrics from /proc and the filesystem. Nothing here is simulated.
package system

import (
	"bufio"
	"fmt"
	"os"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
)

type Info struct {
	Hostname         string  `json:"hostname"`
	OS               string  `json:"os"`
	Arch             string  `json:"arch"`
	CPUCores         int     `json:"cpuCores"`
	CPUPercent       float64 `json:"cpuPercent"`
	MemoryTotalBytes uint64  `json:"memoryTotalBytes"`
	MemoryUsedBytes  uint64  `json:"memoryUsedBytes"`
	DiskTotalBytes   uint64  `json:"diskTotalBytes"`
	DiskUsedBytes    uint64  `json:"diskUsedBytes"`
	LoadAvg1         float64 `json:"loadAvg1"`
	UptimeSeconds    float64 `json:"uptimeSeconds"`
	NetRxBytes       uint64  `json:"netRxBytes"`
	NetTxBytes       uint64  `json:"netTxBytes"`
	DaemonVersion    string  `json:"daemonVersion"`
	DockerAvailable  bool    `json:"dockerAvailable"`
	DockerVersion    string  `json:"dockerVersion,omitempty"`
}

// ParseCPUStat parses the aggregate "cpu" line of /proc/stat into (busy, total) jiffies.
func ParseCPUStat(line string) (busy, total uint64, err error) {
	f := strings.Fields(line)
	if len(f) < 8 || f[0] != "cpu" {
		return 0, 0, fmt.Errorf("unexpected /proc/stat line")
	}
	var v [10]uint64
	for i := 1; i < len(f) && i <= 10; i++ {
		n, perr := strconv.ParseUint(f[i], 10, 64)
		if perr != nil {
			return 0, 0, perr
		}
		v[i-1] = n
	}
	// user nice system idle iowait irq softirq steal
	idle := v[3] + v[4]
	for i := 0; i < 8; i++ {
		total += v[i]
	}
	return total - idle, total, nil
}

// ParseMeminfo returns total and used (total - MemAvailable) bytes.
func ParseMeminfo(r *bufio.Scanner) (total, used uint64) {
	var avail uint64
	for r.Scan() {
		f := strings.Fields(r.Text())
		if len(f) < 2 {
			continue
		}
		kb, _ := strconv.ParseUint(f[1], 10, 64)
		switch f[0] {
		case "MemTotal:":
			total = kb * 1024
		case "MemAvailable:":
			avail = kb * 1024
		}
	}
	if avail > total {
		avail = total
	}
	return total, total - avail
}

// ParseNetDev sums rx/tx bytes over all non-loopback, non-virtual-bridge interfaces.
func ParseNetDev(r *bufio.Scanner) (rx, tx uint64) {
	for r.Scan() {
		line := r.Text()
		i := strings.Index(line, ":")
		if i < 0 {
			continue
		}
		name := strings.TrimSpace(line[:i])
		if name == "lo" || strings.HasPrefix(name, "veth") || strings.HasPrefix(name, "br-") || strings.HasPrefix(name, "docker") {
			continue
		}
		f := strings.Fields(line[i+1:])
		if len(f) < 9 {
			continue
		}
		a, _ := strconv.ParseUint(f[0], 10, 64)
		b, _ := strconv.ParseUint(f[8], 10, 64)
		rx += a
		tx += b
	}
	return
}

// Collector samples CPU in the background so /v1/system returns a true recent-average, not a single-instant value.
type Collector struct {
	dataRoot string
	version  string
	mu       sync.RWMutex
	cpu      float64
	prevBusy uint64
	prevTot  uint64
	stop     chan struct{}
}

func NewCollector(dataRoot, version string) *Collector {
	c := &Collector{dataRoot: dataRoot, version: version, stop: make(chan struct{})}
	c.sampleCPU()
	go func() {
		t := time.NewTicker(2 * time.Second)
		defer t.Stop()
		for {
			select {
			case <-t.C:
				c.sampleCPU()
			case <-c.stop:
				return
			}
		}
	}()
	return c
}

func (c *Collector) Close() { close(c.stop) }

func (c *Collector) sampleCPU() {
	f, err := os.Open("/proc/stat")
	if err != nil {
		return
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	if !sc.Scan() {
		return
	}
	busy, total, err := ParseCPUStat(sc.Text())
	if err != nil {
		return
	}
	c.mu.Lock()
	if c.prevTot != 0 && total > c.prevTot {
		c.cpu = float64(busy-c.prevBusy) / float64(total-c.prevTot) * 100
	}
	c.prevBusy, c.prevTot = busy, total
	c.mu.Unlock()
}

func (c *Collector) Snapshot() (Info, error) {
	info := Info{OS: runtime.GOOS, Arch: runtime.GOARCH, CPUCores: runtime.NumCPU(), DaemonVersion: c.version}
	info.Hostname, _ = os.Hostname()
	c.mu.RLock()
	info.CPUPercent = c.cpu
	c.mu.RUnlock()

	if f, err := os.Open("/proc/meminfo"); err == nil {
		info.MemoryTotalBytes, info.MemoryUsedBytes = ParseMeminfo(bufio.NewScanner(f))
		f.Close()
	} else {
		return info, fmt.Errorf("read meminfo: %w", err)
	}
	if b, err := os.ReadFile("/proc/loadavg"); err == nil {
		if f := strings.Fields(string(b)); len(f) > 0 {
			info.LoadAvg1, _ = strconv.ParseFloat(f[0], 64)
		}
	}
	if b, err := os.ReadFile("/proc/uptime"); err == nil {
		if f := strings.Fields(string(b)); len(f) > 0 {
			info.UptimeSeconds, _ = strconv.ParseFloat(f[0], 64)
		}
	}
	if f, err := os.Open("/proc/net/dev"); err == nil {
		info.NetRxBytes, info.NetTxBytes = ParseNetDev(bufio.NewScanner(f))
		f.Close()
	}
	var st syscall.Statfs_t
	path := c.dataRoot
	if _, err := os.Stat(path); err != nil {
		path = "/"
	}
	if err := syscall.Statfs(path, &st); err == nil {
		info.DiskTotalBytes = st.Blocks * uint64(st.Bsize)
		info.DiskUsedBytes = (st.Blocks - st.Bfree) * uint64(st.Bsize)
	}
	return info, nil
}
