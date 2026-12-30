// Package docker talks to the local Docker Engine over its unix socket. The socket is never exposed beyond this process.
package docker

import (
	"archive/tar"
	"bufio"
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
)

// ErrNotFound is returned when a container or image does not exist.
var ErrNotFound = errors.New("not found")

type Client struct {
	socket string
	http   *http.Client // short timeout, for API calls
	long   *http.Client // no overall timeout, for image pulls (bounded by context)

	cpu cpuHistory

	verMu sync.Mutex
	ver   string
	verAt time.Time
}

func New(socket string) *Client {
	// Keep enough idle connections for the panel's parallel status calls (the default is two).
	tr := &http.Transport{MaxIdleConns: 32, MaxIdleConnsPerHost: 32, IdleConnTimeout: 90 * time.Second, DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, "unix", socket)
	}}
	return &Client{socket: socket, http: &http.Client{Timeout: 60 * time.Second, Transport: tr}, long: &http.Client{Transport: tr}}
}

type apiError struct {
	Message string `json:"message"`
}

func (c *Client) do(ctx context.Context, cl *http.Client, method, path string, body any, out any) (int, error) {
	var rdr io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return 0, err
		}
		rdr = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, "http://docker"+path, rdr)
	if err != nil {
		return 0, err
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := cl.Do(req)
	if err != nil {
		return 0, err
	}
	defer resp.Body.Close()
	if resp.StatusCode == 404 {
		io.Copy(io.Discard, resp.Body)
		return 404, ErrNotFound
	}
	if resp.StatusCode >= 300 {
		var e apiError
		_ = json.NewDecoder(io.LimitReader(resp.Body, 1<<16)).Decode(&e)
		return resp.StatusCode, fmt.Errorf("docker %s %s: %d %s", method, strings.SplitN(path, "?", 2)[0], resp.StatusCode, e.Message)
	}
	if out != nil {
		if err := json.NewDecoder(resp.Body).Decode(out); err != nil {
			return resp.StatusCode, err
		}
	} else {
		io.Copy(io.Discard, resp.Body)
	}
	return resp.StatusCode, nil
}

// Version returns the Docker Engine version, or an error if the engine is unreachable. Whether it is reachable is checked
// every time (with the cheap ping); the version number, which is slow to ask for, is remembered for a minute.
func (c *Client) Version(ctx context.Context) (string, error) {
	if _, err := c.do(ctx, c.http, "GET", "/_ping", nil, nil); err != nil {
		return "", err
	}
	c.verMu.Lock()
	ver, at := c.ver, c.verAt
	c.verMu.Unlock()
	if ver != "" && time.Since(at) < time.Minute {
		return ver, nil
	}
	var v struct{ Version string }
	if _, err := c.do(ctx, c.http, "GET", "/version", nil, &v); err != nil {
		return "", err
	}
	c.verMu.Lock()
	c.ver, c.verAt = v.Version, time.Now()
	c.verMu.Unlock()
	return v.Version, nil
}

func (c *Client) ImageExists(ctx context.Context, ref string) (bool, error) {
	_, err := c.do(ctx, c.http, "GET", "/images/"+url.PathEscape(ref)+"/json", nil, nil)
	if errors.Is(err, ErrNotFound) {
		return false, nil
	}
	return err == nil, err
}

// PullImage pulls ref, reporting each progress status line through onLine. Errors reported inside the stream are returned.
func (c *Client) PullImage(ctx context.Context, ref string, onLine func(string)) error {
	img, tag := ref, "latest"
	if i := strings.LastIndex(ref, ":"); i > strings.LastIndex(ref, "/") {
		img, tag = ref[:i], ref[i+1:]
	}
	req, _ := http.NewRequestWithContext(ctx, "POST", "http://docker/images/create?fromImage="+url.QueryEscape(img)+"&tag="+url.QueryEscape(tag), nil)
	resp, err := c.long.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		var e apiError
		_ = json.NewDecoder(resp.Body).Decode(&e)
		return fmt.Errorf("pull %s: %d %s", ref, resp.StatusCode, e.Message)
	}
	sc := bufio.NewScanner(resp.Body)
	sc.Buffer(make([]byte, 64<<10), 1<<20)
	last := ""
	for sc.Scan() {
		var m struct {
			Status string `json:"status"`
			Error  string `json:"error"`
			ID     string `json:"id"`
		}
		if json.Unmarshal(sc.Bytes(), &m) != nil {
			continue
		}
		if m.Error != "" {
			return fmt.Errorf("pull %s: %s", ref, m.Error)
		}
		if line := strings.TrimSpace(m.ID + " " + m.Status); line != last && onLine != nil {
			onLine(line)
			last = line
		}
	}
	return sc.Err()
}

// BuildImage builds tag from a Dockerfile (no other files in the context). Errors reported inside the build stream are
// returned together with the last output lines, so the caller can say why a build failed (for example no network).
// buildNoise reports lines of the build log that are Docker's own bookkeeping (steps, layer ids, the echoed Dockerfile
// instruction), not output of the commands that ran. They are useless in an error shown to an administrator.
func buildNoise(l string) bool {
	for _, p := range []string{"Step ", "--->", "Running in ", "Removing intermediate container", "Removed intermediate container", "Successfully ", "Sending build context"} {
		if strings.HasPrefix(l, p) {
			return true
		}
	}
	return false
}

// buildError is the message for a failed build: Docker's reason, then the last lines the failing command printed, capped.
func buildError(reason string, tail []string) string {
	msg := "docker build: " + strings.TrimSpace(reason)
	if i := strings.Index(msg, "The command '"); i >= 0 { // "The command '<the whole script>' returned a non-zero code: 1": keep the verdict, drop the script
		if j := strings.LastIndex(msg, "' returned"); j > i {
			msg = msg[:i] + "the install command" + msg[j+1:]
		}
	}
	if len(tail) > 0 {
		msg += ": " + strings.Join(tail, " | ")
	}
	if len(msg) > 400 {
		msg = msg[:400] + "…"
	}
	return msg
}

func (c *Client) BuildImage(ctx context.Context, tag, dockerfile string) error {
	var buf bytes.Buffer
	tw := tar.NewWriter(&buf)
	if err := tw.WriteHeader(&tar.Header{Name: "Dockerfile", Mode: 0o644, Size: int64(len(dockerfile))}); err != nil {
		return err
	}
	if _, err := tw.Write([]byte(dockerfile)); err != nil {
		return err
	}
	if err := tw.Close(); err != nil {
		return err
	}
	req, _ := http.NewRequestWithContext(ctx, "POST", "http://docker/build?t="+url.QueryEscape(tag)+"&rm=1&forcerm=1&pull=0", &buf)
	req.Header.Set("Content-Type", "application/x-tar")
	resp, err := c.long.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 300 {
		var e apiError
		_ = json.NewDecoder(io.LimitReader(resp.Body, 1<<16)).Decode(&e)
		return fmt.Errorf("docker build: %d %s", resp.StatusCode, e.Message)
	}
	sc := bufio.NewScanner(resp.Body)
	sc.Buffer(make([]byte, 64<<10), 1<<20)
	var tail []string
	for sc.Scan() {
		var m struct {
			Stream string `json:"stream"`
			Error  string `json:"error"`
		}
		if json.Unmarshal(sc.Bytes(), &m) != nil {
			continue
		}
		if l := strings.TrimSpace(m.Stream); l != "" && !buildNoise(l) {
			tail = append(tail, l)
			if len(tail) > 3 {
				tail = tail[1:]
			}
		}
		if m.Error != "" {
			return fmt.Errorf("%s", buildError(m.Error, tail))
		}
	}
	return sc.Err()
}

type CreateResponse struct {
	ID string `json:"Id"`
}

// Create creates a container from a raw Engine API config object.
func (c *Client) Create(ctx context.Context, name string, cfg any) (string, error) {
	var r CreateResponse
	if _, err := c.do(ctx, c.http, "POST", "/containers/create?name="+url.QueryEscape(name), cfg, &r); err != nil {
		return "", err
	}
	return r.ID, nil
}

func (c *Client) Start(ctx context.Context, id string) error {
	code, err := c.do(ctx, c.http, "POST", "/containers/"+url.PathEscape(id)+"/start", nil, nil)
	if code == 304 {
		return nil
	}
	return err
}

// Stop sends SIGTERM, then SIGKILL after timeoutSec. The call blocks until the container has stopped.
func (c *Client) Stop(ctx context.Context, id string, timeoutSec int) error {
	cl := &http.Client{Transport: c.http.Transport, Timeout: time.Duration(timeoutSec+30) * time.Second}
	_, err := c.do(ctx, cl, "POST", fmt.Sprintf("/containers/%s/stop?t=%d", url.PathEscape(id), timeoutSec), nil, nil)
	return err
}

func (c *Client) Kill(ctx context.Context, id string) error {
	_, err := c.do(ctx, c.http, "POST", "/containers/"+url.PathEscape(id)+"/kill", nil, nil)
	return err
}

func (c *Client) Remove(ctx context.Context, id string, force bool) error {
	_, err := c.do(ctx, c.http, "DELETE", fmt.Sprintf("/containers/%s?force=%t&v=false", url.PathEscape(id), force), nil, nil)
	return err
}

// Wait blocks until the container is no longer running and returns its exit code.
func (c *Client) Wait(ctx context.Context, id string) (int, error) {
	var r struct{ StatusCode int }
	if _, err := c.do(ctx, c.long, "POST", "/containers/"+url.PathEscape(id)+"/wait?condition=not-running", nil, &r); err != nil {
		return -1, err
	}
	return r.StatusCode, nil
}

type State struct {
	Status     string `json:"Status"`
	Running    bool   `json:"Running"`
	Pid        int    `json:"Pid"`
	OOMKilled  bool   `json:"OOMKilled"`
	ExitCode   int    `json:"ExitCode"`
	StartedAt  string `json:"StartedAt"`
	FinishedAt string `json:"FinishedAt"`
}

type Inspect struct {
	ID     string `json:"Id"`
	Name   string `json:"Name"`
	State  State  `json:"State"`
	Config struct {
		Image  string
		Labels map[string]string
	} `json:"Config"`
	HostConfig      map[string]any `json:"HostConfig"`
	NetworkSettings struct {
		Networks map[string]struct {
			Aliases []string `json:"Aliases"`
		} `json:"Networks"`
	} `json:"NetworkSettings"`
}

func (c *Client) Inspect(ctx context.Context, id string) (*Inspect, error) {
	var i Inspect
	if _, err := c.do(ctx, c.http, "GET", "/containers/"+url.PathEscape(id)+"/json", nil, &i); err != nil {
		return nil, err
	}
	return &i, nil
}

// LogsTail returns the last n lines of combined stdout/stderr (demultiplexed), optionally only since a unix time.
// A negative n returns every line.
func (c *Client) LogsTail(ctx context.Context, id string, n int, since int64) ([]string, error) {
	return c.logs(ctx, id, n, fmt.Sprint(since))
}

// LogsSince returns every line printed since the given time, with the sub-second precision Docker accepts ("seconds.nanoseconds").
func (c *Client) LogsSince(ctx context.Context, id, since string) ([]string, error) {
	return c.logs(ctx, id, -1, since)
}

// LogsBefore returns the last n lines printed before the given time ("seconds.nanoseconds"); a negative n returns all of them.
// Docker's own tail is applied before its time filter, so the lines are read with the filter alone and cut here: the log is
// capped (see LogConfig in the container spec), which keeps this bounded.
func (c *Client) LogsBefore(ctx context.Context, id, until string, n int) ([]string, error) {
	req, _ := http.NewRequestWithContext(ctx, "GET", fmt.Sprintf("http://docker/containers/%s/logs?stdout=1&stderr=1&tail=all&until=%s", url.PathEscape(id), url.QueryEscape(until)), nil)
	resp, err := c.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode == 404 {
		return nil, ErrNotFound
	}
	if resp.StatusCode >= 300 {
		return nil, fmt.Errorf("docker logs: %d", resp.StatusCode)
	}
	lines, err := DemuxLines(resp.Body)
	if n >= 0 && len(lines) > n {
		lines = lines[len(lines)-n:]
	}
	return lines, err
}

func (c *Client) logs(ctx context.Context, id string, n int, since string) ([]string, error) {
	tail := "all"
	if n >= 0 {
		tail = fmt.Sprint(n)
	}
	req, _ := http.NewRequestWithContext(ctx, "GET", fmt.Sprintf("http://docker/containers/%s/logs?stdout=1&stderr=1&tail=%s&since=%s", url.PathEscape(id), tail, url.QueryEscape(since)), nil)
	resp, err := c.http.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode == 404 {
		return nil, ErrNotFound
	}
	if resp.StatusCode >= 300 {
		return nil, fmt.Errorf("docker logs: %d", resp.StatusCode)
	}
	return DemuxLines(resp.Body)
}

// DemuxLines reads Docker's multiplexed stream framing (8-byte header: stream, 0,0,0, big-endian length).
func DemuxLines(r io.Reader) ([]string, error) {
	var lines []string
	err := DemuxEach(r, func(l string) { lines = append(lines, l) })
	return lines, err
}

// DemuxEach is the incremental form of DemuxLines: fn is called once per complete line as soon as it arrives. A
// trailing partial line is delivered when the stream ends. It returns nil at a clean end of stream.
func DemuxEach(r io.Reader, fn func(string)) error {
	var partial strings.Builder
	hdr := make([]byte, 8)
	for {
		if _, err := io.ReadFull(r, hdr); err != nil {
			if partial.Len() > 0 {
				fn(partial.String())
			}
			if err == io.EOF || err == io.ErrUnexpectedEOF {
				return nil
			}
			return err
		}
		n := binary.BigEndian.Uint32(hdr[4:8])
		if n > 1<<20 {
			return fmt.Errorf("log frame too large")
		}
		buf := make([]byte, n)
		if _, err := io.ReadFull(r, buf); err != nil {
			return err
		}
		partial.Write(buf)
		s := partial.String()
		for {
			i := strings.IndexByte(s, '\n')
			if i < 0 {
				break
			}
			fn(strings.TrimRight(s[:i], "\r"))
			s = s[i+1:]
		}
		partial.Reset()
		partial.WriteString(s)
	}
}

// StreamHooks tell the caller of LogsFollow about the stream itself. Both run on the goroutine that called LogsFollow.
type StreamHooks struct {
	Opened func() // the engine accepted the request; lines may follow
	Idle   func() // every line received so far has been delivered and the next read may wait
}

type hooksKey struct{}

// WithStreamHooks attaches hooks to the context given to LogsFollow.
func WithStreamHooks(ctx context.Context, h StreamHooks) context.Context {
	return context.WithValue(ctx, hooksKey{}, h)
}

type idleReader struct {
	br   *bufio.Reader
	idle func()
}

func (r idleReader) Read(p []byte) (int, error) {
	if r.br.Buffered() == 0 {
		r.idle()
	}
	return r.br.Read(p)
}

// LogsFollow streams the container's combined stdout/stderr, calling fn per line, until ctx is cancelled or the
// container stops (the engine then closes the stream). tail < 0 means all lines; since is a unix time with optional
// fractional seconds ("" = no lower bound).
func (c *Client) LogsFollow(ctx context.Context, id string, tail int, since string, fn func(string)) error {
	t := "all"
	if tail >= 0 {
		t = fmt.Sprint(tail)
	}
	q := fmt.Sprintf("stdout=1&stderr=1&follow=1&tail=%s", t)
	if since != "" {
		q += "&since=" + url.QueryEscape(since)
	}
	req, _ := http.NewRequestWithContext(ctx, "GET", "http://docker/containers/"+url.PathEscape(id)+"/logs?"+q, nil)
	resp, err := c.long.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode == 404 {
		return ErrNotFound
	}
	if resp.StatusCode >= 300 {
		return fmt.Errorf("docker logs: %d", resp.StatusCode)
	}
	hooks, _ := ctx.Value(hooksKey{}).(StreamHooks)
	if hooks.Opened != nil {
		hooks.Opened()
	}
	var body io.Reader = resp.Body
	if hooks.Idle != nil {
		body = idleReader{bufio.NewReaderSize(resp.Body, 32<<10), hooks.Idle}
	}
	err = DemuxEach(body, fn)
	if ctx.Err() != nil {
		return nil
	}
	return err
}

// SendStdin writes one line to the container's stdin through an attach connection. The container keeps stdin open
// (OpenStdin without StdinOnce), so closing our side does not close the process's stdin.
func (c *Client) SendStdin(ctx context.Context, id, line string) error {
	d := net.Dialer{Timeout: 5 * time.Second}
	conn, err := d.DialContext(ctx, "unix", c.socket)
	if err != nil {
		return err
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(10 * time.Second))
	req := fmt.Sprintf("POST /containers/%s/attach?stream=1&stdin=1 HTTP/1.1\r\nHost: docker\r\nUpgrade: tcp\r\nConnection: Upgrade\r\nContent-Length: 0\r\n\r\n", url.PathEscape(id))
	if _, err := conn.Write([]byte(req)); err != nil {
		return err
	}
	br := bufio.NewReader(conn)
	resp, err := http.ReadResponse(br, nil)
	if err != nil {
		return err
	}
	switch {
	case resp.StatusCode == 404:
		return ErrNotFound
	case resp.StatusCode != 101 && resp.StatusCode != 200:
		return fmt.Errorf("docker attach: %d", resp.StatusCode)
	}
	if _, err := conn.Write([]byte(line + "\n")); err != nil {
		return err
	}
	if uc, ok := conn.(*net.UnixConn); ok {
		_ = uc.CloseWrite()
	}
	// Let the engine drain and close so the bytes are certainly delivered before we hang up.
	_ = conn.SetReadDeadline(time.Now().Add(2 * time.Second))
	_, _ = io.Copy(io.Discard, io.LimitReader(br, 1<<16))
	return nil
}

type Stats struct {
	CPUPercent  float64 `json:"cpuPercent"`
	MemoryBytes uint64  `json:"memoryBytes"`
	MemoryLimit uint64  `json:"memoryLimitBytes"`
	NetRxBytes  uint64  `json:"netRxBytes"`
	NetTxBytes  uint64  `json:"netTxBytes"`
	Pids        uint64  `json:"pids"`
	// What the container's memory is made of (cgroup memory.stat): anonymous memory (heap, metaspace, stacks, native),
	// page cache that the kernel can drop, memory-backed files (/tmp), and kernel memory charged to the container.
	AnonBytes   uint64 `json:"anonBytes"`
	FileBytes   uint64 `json:"fileBytes"`
	ShmemBytes  uint64 `json:"shmemBytes"`
	KernelBytes uint64 `json:"kernelBytes"`
	// PeakBytes is the highest working set the daemon has seen since this container started (set by the server manager,
	// which remembers it between samples). The cgroup's own memory.peak is deliberately not used: it counts page cache,
	// which fills up to the limit on any busy disk and is dropped by the kernel before anything is killed.
	PeakBytes uint64 `json:"peakBytes"`
	// CPU throttling counters (cumulative since the container started): how many scheduler periods there were and in how
	// many of them the container was held back by its CPU limit, and for how long.
	CPUPeriods          uint64 `json:"cpuPeriods"`
	CPUThrottledPeriods uint64 `json:"cpuThrottledPeriods"`
	CPUThrottledNanos   uint64 `json:"cpuThrottledNanos"`
}

// MemoryBreakdown reads the parts of a container's memory out of the cgroup statistics. It understands cgroup v2 (anon,
// file, shmem, kernel) and v1 (rss, cache, shmem, kernel_stack/slab). File is reported without the memory-backed part,
// which both versions count inside it.
func MemoryBreakdown(m map[string]uint64) (anon, file, shmem, kernel uint64) {
	first := func(keys ...string) uint64 {
		for _, k := range keys {
			if v, ok := m[k]; ok {
				return v
			}
		}
		return 0
	}
	anon = first("anon", "total_rss", "rss")
	file = first("file", "total_cache", "cache")
	shmem = first("shmem", "total_shmem")
	if v, ok := m["kernel"]; ok {
		kernel = v
	} else {
		kernel = first("kernel_stack", "total_kernel_stack") + first("slab", "total_slab") + first("pagetables", "total_pagetables")
	}
	if file >= shmem {
		file -= shmem
	} else {
		file = 0
	}
	return
}

type rawStats struct {
	CPUStats struct {
		CPUUsage struct {
			TotalUsage uint64 `json:"total_usage"`
		} `json:"cpu_usage"`
		SystemUsage    uint64 `json:"system_cpu_usage"`
		OnlineCPUs     uint64 `json:"online_cpus"`
		ThrottlingData struct {
			Periods          uint64 `json:"periods"`
			ThrottledPeriods uint64 `json:"throttled_periods"`
			ThrottledTime    uint64 `json:"throttled_time"`
		} `json:"throttling_data"`
	} `json:"cpu_stats"`
	PreCPUStats struct {
		CPUUsage struct {
			TotalUsage uint64 `json:"total_usage"`
		} `json:"cpu_usage"`
		SystemUsage uint64 `json:"system_cpu_usage"`
	} `json:"precpu_stats"`
	MemoryStats struct {
		Usage uint64            `json:"usage"`
		Limit uint64            `json:"limit"`
		Stats map[string]uint64 `json:"stats"`
	} `json:"memory_stats"`
	Networks map[string]struct {
		RxBytes uint64 `json:"rx_bytes"`
		TxBytes uint64 `json:"tx_bytes"`
	} `json:"networks"`
	PidsStats struct {
		Current uint64 `json:"current"`
	} `json:"pids_stats"`
}

func (c *Client) sample(ctx context.Context, id string) (*rawStats, cpuSample, error) {
	var raw rawStats
	// one-shot answers at once. An engine too old to know it takes two samples itself and fills precpu_stats.
	if _, err := c.do(ctx, c.http, "GET", "/containers/"+url.PathEscape(id)+"/stats?stream=false&one-shot=true", nil, &raw); err != nil {
		return nil, cpuSample{}, err
	}
	return &raw, cpuSample{at: time.Now(), total: raw.CPUStats.CPUUsage.TotalUsage, system: raw.CPUStats.SystemUsage}, nil
}

// StatsOnce returns one real sample. CPU% is relative to one core (100 = one full core), matching `docker stats`; it covers
// the time since the previous call for this container (between one and thirty seconds).
func (c *Client) StatsOnce(ctx context.Context, id string) (*Stats, error) {
	raw, cur, err := c.sample(ctx, id)
	if err != nil {
		return nil, err
	}
	base := cpuSample{total: raw.PreCPUStats.CPUUsage.TotalUsage, system: raw.PreCPUStats.SystemUsage}
	if base.system == 0 && cur.system > 0 {
		b, ok := c.cpu.baseline(id, cur)
		if !ok { // nothing to compare with yet: measure over a short moment
			c.cpu.add(id, cur)
			select {
			case <-time.After(cpuFirstIn):
			case <-ctx.Done():
				return nil, ctx.Err()
			}
			b = cur
			if raw, cur, err = c.sample(ctx, id); err != nil {
				return nil, err
			}
		}
		base = b
		c.cpu.add(id, cur)
	}
	var rx, tx uint64
	for _, n := range raw.Networks {
		rx += n.RxBytes
		tx += n.TxBytes
	}
	s := &Stats{NetRxBytes: rx, NetTxBytes: tx, MemoryBytes: raw.MemoryStats.Usage, MemoryLimit: raw.MemoryStats.Limit, Pids: raw.PidsStats.Current}
	s.AnonBytes, s.FileBytes, s.ShmemBytes, s.KernelBytes = MemoryBreakdown(raw.MemoryStats.Stats)
	s.CPUPeriods, s.CPUThrottledPeriods, s.CPUThrottledNanos = raw.CPUStats.ThrottlingData.Periods, raw.CPUStats.ThrottlingData.ThrottledPeriods, raw.CPUStats.ThrottlingData.ThrottledTime
	// Match `docker stats`: subtract reclaimable page cache.
	for _, k := range []string{"inactive_file", "total_inactive_file"} {
		if v, ok := raw.MemoryStats.Stats[k]; ok && v < s.MemoryBytes {
			s.MemoryBytes -= v
			break
		}
	}
	cpuDelta := float64(cur.total) - float64(base.total)
	sysDelta := float64(cur.system) - float64(base.system)
	if cpuDelta > 0 && sysDelta > 0 {
		s.CPUPercent = cpuDelta / sysDelta * float64(raw.CPUStats.OnlineCPUs) * 100
	}
	return s, nil
}

// ── networks ──

// ManagedLabel marks every network Enderite creates; the daemon never modifies or deletes networks without it.
const ManagedLabel = "enderite.managed"

type NetworkSpec struct {
	Internal bool   `json:"internal"`
	Subnet   string `json:"subnet"`
}

type NetworkInfo struct {
	Exists     bool     `json:"exists"`
	ID         string   `json:"networkId"`
	Internal   bool     `json:"internal"`
	Subnet     string   `json:"subnet"`
	Containers []string `json:"containers"` // container names
}

type networkInspect struct {
	ID       string            `json:"Id"`
	Internal bool              `json:"Internal"`
	Labels   map[string]string `json:"Labels"`
	IPAM     struct {
		Config []struct {
			Subnet string `json:"Subnet"`
		} `json:"Config"`
	} `json:"IPAM"`
	Containers map[string]struct {
		Name string `json:"Name"`
	} `json:"Containers"`
}

func (c *Client) InspectNetwork(ctx context.Context, name string) (*NetworkInfo, error) {
	var n networkInspect
	if _, err := c.do(ctx, c.http, "GET", "/networks/"+url.PathEscape(name), nil, &n); err != nil {
		return nil, err
	}
	if n.Labels[ManagedLabel] != "true" {
		return nil, fmt.Errorf("network %q exists but is not managed by Enderite", name)
	}
	info := &NetworkInfo{Exists: true, ID: n.ID, Internal: n.Internal, Containers: []string{}}
	if len(n.IPAM.Config) > 0 {
		info.Subnet = n.IPAM.Config[0].Subnet
	}
	for _, ct := range n.Containers {
		info.Containers = append(info.Containers, ct.Name)
	}
	return info, nil
}

// EnsureNetwork creates a user-defined bridge network, or returns the existing one if it matches the spec.
func (c *Client) EnsureNetwork(ctx context.Context, name string, s NetworkSpec) (string, error) {
	if s.Subnet != "" {
		if _, _, err := net.ParseCIDR(s.Subnet); err != nil {
			return "", fmt.Errorf("subnet %q is not a valid CIDR", s.Subnet)
		}
	}
	if info, err := c.InspectNetwork(ctx, name); err == nil {
		if info.Internal != s.Internal || (s.Subnet != "" && info.Subnet != s.Subnet) {
			return "", fmt.Errorf("network %s already exists with different settings; delete it first", name)
		}
		return info.ID, nil
	} else if !errors.Is(err, ErrNotFound) {
		return "", err
	}
	body := map[string]any{
		"Name": name, "Driver": "bridge", "Internal": s.Internal, "CheckDuplicate": true,
		"Labels": map[string]string{ManagedLabel: "true"},
	}
	if s.Subnet != "" {
		body["IPAM"] = map[string]any{"Config": []map[string]string{{"Subnet": s.Subnet}}}
	}
	var r struct {
		ID string `json:"Id"`
	}
	if _, err := c.do(ctx, c.http, "POST", "/networks/create", body, &r); err != nil {
		return "", err
	}
	return r.ID, nil
}

// RemoveNetwork deletes a managed network. Docker refuses while containers are attached.
func (c *Client) RemoveNetwork(ctx context.Context, name string) error {
	if _, err := c.InspectNetwork(ctx, name); err != nil {
		return err
	}
	_, err := c.do(ctx, c.http, "DELETE", "/networks/"+url.PathEscape(name), nil, nil)
	return err
}

// ConnectNetwork attaches a container to a network with extra DNS aliases.
func (c *Client) ConnectNetwork(ctx context.Context, network, container string, aliases []string) error {
	body := map[string]any{"Container": container, "EndpointConfig": map[string]any{"Aliases": aliases}}
	_, err := c.do(ctx, c.http, "POST", "/networks/"+url.PathEscape(network)+"/connect", body, nil)
	return err
}
