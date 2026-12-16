package servers

import (
	"bufio"
	"bytes"
	"context"
	"fmt"
	"os"
	"sort"
	"strconv"
	"strings"

	"github.com/xii69/enderite/daemon/internal/docker"
)

// Listener is a port a running server has open inside its container.
type Listener struct {
	Protocol string `json:"protocol"` // tcp | udp
	Port     int    `json:"port"`
	// LoopbackOnly is true when every socket on the port is bound to 127.x / ::1: publishing the port would not make it reachable.
	LoopbackOnly bool `json:"loopbackOnly"`
}

const (
	tcpListen = "0A"
	udpBound  = "07"
	// ephemeralLow is the start of Linux's default ephemeral range; unconnected UDP sockets in it are almost always
	// outgoing traffic (DNS, NTP, query helpers), not a service.
	ephemeralLow = 32768
)

// ParseProcNet reads /proc/net/{tcp,tcp6,udp,udp6} text and returns what is listening (tcp) or bound and unconnected (udp).
// It is pure so it can be tested; v6 selects the address width.
func ParseProcNet(proto string, data []byte, v6 bool) []Listener {
	want := tcpListen
	if proto == "udp" {
		want = udpBound
	}
	type key struct {
		proto string
		port  int
	}
	seen := map[key]*Listener{}
	sc := bufio.NewScanner(bytes.NewReader(data))
	sc.Buffer(make([]byte, 0, 64*1024), 1<<20)
	for sc.Scan() {
		f := strings.Fields(sc.Text())
		if len(f) < 4 || !strings.Contains(f[1], ":") || f[0] == "sl" {
			continue
		}
		if f[3] != want {
			continue
		}
		addr, portHex, _ := strings.Cut(f[1], ":")
		port, err := strconv.ParseInt(portHex, 16, 32)
		if err != nil || port <= 0 || port > 65535 {
			continue
		}
		if proto == "udp" {
			// a connected UDP socket has a remote address; only an unconnected one is a service
			if rem := f[2]; !strings.HasPrefix(rem, strings.Repeat("0", len(addr))+":0000") {
				continue
			}
			if int(port) >= ephemeralLow {
				continue
			}
		}
		loop := isLoopbackHex(addr, v6)
		k := key{proto, int(port)}
		if cur, ok := seen[k]; ok {
			cur.LoopbackOnly = cur.LoopbackOnly && loop
		} else {
			seen[k] = &Listener{Protocol: proto, Port: int(port), LoopbackOnly: loop}
		}
	}
	out := make([]Listener, 0, len(seen))
	for _, l := range seen {
		out = append(out, *l)
	}
	return out
}

// isLoopbackHex reports whether a /proc/net address (hex, host byte order words) is 127.0.0.0/8 or ::1.
func isLoopbackHex(h string, v6 bool) bool {
	if !v6 {
		return len(h) == 8 && strings.HasSuffix(strings.ToUpper(h), "7F")
	}
	h = strings.ToUpper(h)
	if len(h) != 32 {
		return false
	}
	if h == "00000000000000000000000001000000" { // ::1
		return true
	}
	// ::ffff:127.x.x.x (IPv4-mapped)
	return strings.HasPrefix(h, "0000000000000000FFFF0000") && strings.HasSuffix(h, "7F")
}

// Listening returns the ports the running server has open, read from the container's network namespace.
func (m *Manager) Listening(ctx context.Context, id string) ([]Listener, error) {
	if !ValidID(id) {
		return nil, fmt.Errorf("invalid server id")
	}
	ins, err := m.Docker.Inspect(ctx, ContainerName(id))
	if err != nil {
		if err == docker.ErrNotFound {
			return []Listener{}, nil
		}
		return nil, err
	}
	if !ins.State.Running || ins.State.Pid <= 0 {
		return []Listener{}, nil
	}
	var all []Listener
	for _, f := range []struct {
		file, proto string
		v6          bool
	}{{"tcp", "tcp", false}, {"tcp6", "tcp", true}, {"udp", "udp", false}, {"udp6", "udp", true}} {
		b, err := os.ReadFile(fmt.Sprintf("/proc/%d/net/%s", ins.State.Pid, f.file))
		if err != nil {
			if os.IsNotExist(err) {
				continue // IPv6 may be disabled
			}
			return nil, fmt.Errorf("read the container's sockets: %w", err)
		}
		all = append(all, ParseProcNet(f.proto, b, f.v6)...)
	}
	// merge v4 and v6 results for the same port
	type key struct {
		p string
		n int
	}
	merged := map[key]*Listener{}
	for i := range all {
		l := all[i]
		k := key{l.Protocol, l.Port}
		if cur, ok := merged[k]; ok {
			cur.LoopbackOnly = cur.LoopbackOnly && l.LoopbackOnly
		} else {
			merged[k] = &l
		}
	}
	out := make([]Listener, 0, len(merged))
	for _, l := range merged {
		out = append(out, *l)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Port != out[j].Port {
			return out[i].Port < out[j].Port
		}
		return out[i].Protocol < out[j].Protocol
	})
	return out, nil
}
