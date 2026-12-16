// Package dbsvc runs database containers (MariaDB, Redis) for the panel's Databases and Redis pages.
// The panel never sends a command line: the daemon builds the container itself from a validated spec,
// so this API cannot be used to run arbitrary programs.
package dbsvc

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"

	"github.com/xii69/enderite/daemon/internal/docker"
	"github.com/xii69/enderite/daemon/internal/jobs"
	"github.com/xii69/enderite/daemon/internal/servers"
)

const (
	KindMariaDB = "mariadb"
	KindRedis   = "redis"
	// Port is the port every service listens on inside its container.
	MariaDBPort = 3306
	// Limits of the max connections setting. MariaDB itself allows 1-100000; below 10 the panel and a plugin could lock each
	// other out, and every connection costs memory (a few hundred KiB idle, much more when busy), so the upper end is a
	// sanity bound, not a recommendation.
	MinMaxConnections = 10
	MaxMaxConnections = 10000
	RedisPort         = 6379
)

var (
	// ErrNotFound / ErrConflict map onto the daemon's 404 / 409 answers.
	ErrNotFound = servers.ErrNotFound
	ErrConflict = servers.ErrConflict

	imageRe    = map[string]*regexp.Regexp{KindMariaDB: regexp.MustCompile(`^(docker\.io/library/)?mariadb(:[A-Za-z0-9][A-Za-z0-9._-]{0,63})?$`), KindRedis: regexp.MustCompile(`^(docker\.io/library/)?(redis|valkey/valkey)(:[A-Za-z0-9][A-Za-z0-9._-]{0,63})?$`)}
	aliasRe    = regexp.MustCompile(`^[a-z0-9]([a-z0-9-]{0,38}[a-z0-9])?$`)
	passwordRe = regexp.MustCompile(`^[A-Za-z0-9._~+=-]{16,128}$`)
	policies   = map[string]bool{"noeviction": true, "allkeys-lru": true, "allkeys-lfu": true, "volatile-lru": true, "volatile-lfu": true, "allkeys-random": true, "volatile-ttl": true}
)

// Spec describes one database container.
type Spec struct {
	Kind     string `json:"kind"`
	Image    string `json:"image"`
	Password string `json:"password"` // root password (MariaDB) or requirepass (Redis)
	MemoryMB int64  `json:"memoryMb"`
	CPUPct   int64  `json:"cpuPercent"`
	// HostPort is published on 127.0.0.1 so the panel (on the same machine) can administer the instance. 0 = not published.
	HostPort int                 `json:"hostPort"`
	Networks []servers.NetAttach `json:"networks"`
	// MariaDB only (protocol 24): --max-connections. 0 leaves MariaDB's own default (151). Omitted from the hash when 0, so
	// containers made before this setting existed are not recreated.
	MaxConnections int `json:"maxConnections,omitempty"`
	// Redis only.
	MaxMemoryPolicy string `json:"maxMemoryPolicy"`
	AppendOnly      bool   `json:"appendOnly"`
}

func (s *Spec) Validate() error {
	re, ok := imageRe[s.Kind]
	if !ok {
		return fmt.Errorf("kind must be mariadb or redis")
	}
	if s.Image == "" {
		return fmt.Errorf("image is required")
	}
	if !re.MatchString(s.Image) {
		return fmt.Errorf("image %q is not an official %s image reference", s.Image, s.Kind)
	}
	if !passwordRe.MatchString(s.Password) {
		return fmt.Errorf("password must be 16-128 characters from A-Z a-z 0-9 . _ ~ + = -")
	}
	if s.MemoryMB < 64 || s.MemoryMB > 1<<20 {
		return fmt.Errorf("memoryMb must be between 64 and 1048576")
	}
	if s.CPUPct < 10 || s.CPUPct > 6400 {
		return fmt.Errorf("cpuPercent must be between 10 and 6400")
	}
	if s.HostPort != 0 && (s.HostPort < 1024 || s.HostPort > 65535) {
		return fmt.Errorf("hostPort must be 0 or between 1024 and 65535")
	}
	if len(s.Networks) > 4 {
		return fmt.Errorf("at most 4 networks")
	}
	for _, n := range s.Networks {
		if !servers.ValidID(n.ID) {
			return fmt.Errorf("invalid network id")
		}
		if len(n.Aliases) > 4 {
			return fmt.Errorf("at most 4 aliases per network")
		}
		for _, a := range n.Aliases {
			if !aliasRe.MatchString(a) {
				return fmt.Errorf("alias %q must be a DNS label (lower-case letters, digits, -)", a)
			}
		}
	}
	if s.Kind == KindRedis && s.MaxConnections != 0 {
		return fmt.Errorf("maxConnections only applies to MariaDB")
	}
	if s.Kind == KindMariaDB && s.MaxConnections != 0 && (s.MaxConnections < MinMaxConnections || s.MaxConnections > MaxMaxConnections) {
		return fmt.Errorf("maxConnections must be 0 (MariaDB's default) or between %d and %d", MinMaxConnections, MaxMaxConnections)
	}
	if s.Kind == KindRedis && s.MaxMemoryPolicy != "" && !policies[s.MaxMemoryPolicy] {
		return fmt.Errorf("unknown maxMemoryPolicy %q", s.MaxMemoryPolicy)
	}
	return nil
}

// Status is what the panel needs to know about a service container.
type Status struct {
	Exists     bool   `json:"exists"`
	Status     string `json:"status"`
	Running    bool   `json:"running"`
	ExitCode   int    `json:"exitCode"`
	OOMKilled  bool   `json:"oomKilled"`
	StartedAt  string `json:"startedAt,omitempty"`
	FinishedAt string `json:"finishedAt,omitempty"`
	Image      string `json:"image,omitempty"`
}

type Manager struct {
	Root   string // dataRoot
	NodeID string
	User   string
	Docker *docker.Client
	Jobs   *jobs.Store

	mu    sync.Mutex
	locks map[string]*sync.Mutex
}

func ContainerName(id string) string { return "enderite-db-" + id }

func (m *Manager) Dir(id string) string { return filepath.Join(m.Root, "services", id) }

func (m *Manager) lock(id string) func() {
	m.mu.Lock()
	if m.locks == nil {
		m.locks = map[string]*sync.Mutex{}
	}
	l := m.locks[id]
	if l == nil {
		l = &sync.Mutex{}
		m.locks[id] = l
	}
	m.mu.Unlock()
	l.Lock()
	return l.Unlock
}

// redisConf is written next to (not inside) the data directory with mode 0600, so the password is neither on
// the command line nor in the container environment.
func redisConf(s *Spec) string {
	var b strings.Builder
	b.WriteString("bind 0.0.0.0\nprotected-mode yes\nport 6379\ndir /data\n")
	fmt.Fprintf(&b, "requirepass %s\n", s.Password)
	if s.AppendOnly {
		b.WriteString("appendonly yes\n")
	} else {
		b.WriteString("appendonly no\nsave 900 1 300 10 60 10000\n")
	}
	policy := s.MaxMemoryPolicy
	if policy == "" {
		policy = "noeviction"
	}
	fmt.Fprintf(&b, "maxmemory %dmb\nmaxmemory-policy %s\n", s.MemoryMB*3/4, policy)
	return b.String()
}

func containerConfig(id, nodeID, user, dataDir, confPath string, s *Spec) map[string]any {
	var cmd, env []string
	binds := []string{dataDir + ":/data:rw"}
	tmpfs := map[string]string{"/tmp": "rw,nosuid,mode=1777,size=128m"}
	port := MariaDBPort
	switch s.Kind {
	case KindMariaDB:
		binds = []string{dataDir + ":/var/lib/mysql:rw"}
		tmpfs["/run/mysqld"] = "rw,nosuid,mode=1777,size=16m"
		cmd = []string{"mariadbd", "--character-set-server=utf8mb4", "--collation-server=utf8mb4_unicode_ci", "--skip-name-resolve"}
		if s.MaxConnections != 0 {
			cmd = append(cmd, fmt.Sprintf("--max-connections=%d", s.MaxConnections))
		}
		env = []string{"MARIADB_ROOT_PASSWORD=" + s.Password, "MARIADB_ROOT_HOST=%", "MARIADB_AUTO_UPGRADE=1"}
	case KindRedis:
		port = RedisPort
		binds = append(binds, confPath+":/etc/redis/redis.conf:ro")
		cmd = []string{"redis-server", "/etc/redis/redis.conf"}
	}
	key := fmt.Sprintf("%d/tcp", port)
	bindings := map[string]any{}
	if s.HostPort != 0 {
		bindings[key] = []map[string]string{{"HostIp": "127.0.0.1", "HostPort": fmt.Sprint(s.HostPort)}}
	}
	mem := s.MemoryMB * 1024 * 1024
	return map[string]any{
		"Image": s.Image, "Cmd": cmd, "Env": env, "User": user, "Tty": false, "StopTimeout": 60,
		"ExposedPorts": map[string]any{key: struct{}{}},
		"Labels": map[string]string{
			"enderite.managed": "true", "enderite.service": id, "enderite.kind": s.Kind, "enderite.node": nodeID, "enderite.spec_hash": specHash(user, dataDir, s),
		},
		"HostConfig": map[string]any{
			"Binds": binds, "Memory": mem, "MemorySwap": mem, "NanoCpus": s.CPUPct * 10_000_000, "PidsLimit": int64(2048),
			"CapDrop": []string{"ALL"}, "SecurityOpt": []string{"no-new-privileges:true"}, "ReadonlyRootfs": true, "Tmpfs": tmpfs,
			"Privileged": false, "Init": true, "PortBindings": bindings, "RestartPolicy": map[string]any{"Name": "unless-stopped"},
			"LogConfig": map[string]any{"Type": "json-file", "Config": map[string]string{"max-size": "10m", "max-file": "3"}},
		},
	}
}

func specHash(user, dir string, s *Spec) string {
	n := append([]servers.NetAttach{}, s.Networks...)
	sort.Slice(n, func(i, j int) bool { return n[i].ID < n[j].ID })
	c := *s
	c.Networks = n
	return hashOf(struct {
		S    Spec
		User string
		Dir  string
	}{c, user, dir})
}

// Ensure pulls the image when needed and (re)creates the container for spec. It never starts it.
// A running service must be stopped before its configuration changes.
func (m *Manager) Ensure(ctx context.Context, id string, s *Spec, onLine func(string)) error {
	if !servers.ValidID(id) {
		return errors.New("invalid service id")
	}
	if err := s.Validate(); err != nil {
		return err
	}
	defer m.lock(id)()
	dir := m.Dir(id)
	data := filepath.Join(dir, "data")
	if err := os.MkdirAll(data, 0o750); err != nil {
		return err
	}
	servers.ChownTree(dir, m.User)
	conf := filepath.Join(dir, "redis.conf")
	if s.Kind == KindRedis {
		if err := os.WriteFile(conf, []byte(redisConf(s)), 0o600); err != nil {
			return err
		}
		servers.ChownTree(conf, m.User)
	}
	name := ContainerName(id)
	hash := specHash(m.User, data, s)
	if ins, err := m.Docker.Inspect(ctx, name); err == nil {
		if ins.Config.Labels["enderite.spec_hash"] == hash {
			return nil
		}
		if ins.State.Running {
			return fmt.Errorf("%w: stop it before changing its configuration", ErrConflict)
		}
		if err := m.Docker.Remove(ctx, name, true); err != nil {
			return err
		}
	} else if !errors.Is(err, docker.ErrNotFound) {
		return err
	}
	if ok, err := m.Docker.ImageExists(ctx, s.Image); err != nil {
		return err
	} else if !ok {
		if err := m.Docker.PullImage(ctx, s.Image, onLine); err != nil {
			return fmt.Errorf("pulling %s: %w", s.Image, err)
		}
	}
	for _, n := range s.Networks {
		if _, err := m.Docker.InspectNetwork(ctx, servers.NetworkName(n.ID)); err != nil {
			if errors.Is(err, docker.ErrNotFound) {
				return fmt.Errorf("network %s does not exist on this node", n.ID)
			}
			return err
		}
	}
	cid, err := m.Docker.Create(ctx, name, containerConfig(id, m.NodeID, m.User, data, conf, s))
	if err != nil {
		return err
	}
	for _, n := range s.Networks {
		if err := m.Docker.ConnectNetwork(ctx, servers.NetworkName(n.ID), cid, n.Aliases); err != nil {
			_ = m.Docker.Remove(ctx, name, true)
			return fmt.Errorf("attaching network %s: %w", n.ID, err)
		}
	}
	return nil
}

func (m *Manager) Status(ctx context.Context, id string) (Status, error) {
	if !servers.ValidID(id) {
		return Status{}, errors.New("invalid service id")
	}
	ins, err := m.Docker.Inspect(ctx, ContainerName(id))
	if errors.Is(err, docker.ErrNotFound) {
		return Status{Status: "absent"}, nil
	}
	if err != nil {
		return Status{}, err
	}
	return Status{Exists: true, Status: ins.State.Status, Running: ins.State.Running, ExitCode: ins.State.ExitCode, OOMKilled: ins.State.OOMKilled, StartedAt: ins.State.StartedAt, FinishedAt: ins.State.FinishedAt, Image: ins.Config.Image}, nil
}

func (m *Manager) Power(ctx context.Context, id, action string) error {
	if !servers.ValidID(id) {
		return errors.New("invalid service id")
	}
	defer m.lock(id)()
	name := ContainerName(id)
	ins, err := m.Docker.Inspect(ctx, name)
	if err != nil {
		if errors.Is(err, docker.ErrNotFound) {
			return fmt.Errorf("%w: the container does not exist; apply the configuration first", ErrNotFound)
		}
		return err
	}
	switch action {
	case "start":
		if ins.State.Running {
			return nil
		}
		return m.Docker.Start(ctx, name)
	case "stop":
		if !ins.State.Running {
			return nil
		}
		return m.Docker.Stop(ctx, name, 60)
	case "restart":
		if ins.State.Running {
			if err := m.Docker.Stop(ctx, name, 60); err != nil {
				return err
			}
		}
		return m.Docker.Start(ctx, name)
	case "kill":
		return m.Docker.Kill(ctx, name)
	}
	return fmt.Errorf("action must be start, stop, restart or kill")
}

func (m *Manager) Logs(ctx context.Context, id string, tail int) ([]string, error) {
	if !servers.ValidID(id) {
		return nil, errors.New("invalid service id")
	}
	if tail < 1 || tail > 2000 {
		tail = 200
	}
	l, err := m.Docker.LogsTail(ctx, ContainerName(id), tail, 0)
	if errors.Is(err, docker.ErrNotFound) || (err == nil && l == nil) {
		return []string{}, nil
	}
	return l, err
}

// Remove deletes the container; purge also deletes the data (only strictly inside dataRoot/services/<uuid>).
func (m *Manager) Remove(ctx context.Context, id string, purge bool) error {
	if !servers.ValidID(id) {
		return errors.New("invalid service id")
	}
	defer m.lock(id)()
	if err := m.Docker.Remove(ctx, ContainerName(id), true); err != nil && !errors.Is(err, docker.ErrNotFound) {
		return err
	}
	if purge {
		dir := m.Dir(id)
		if filepath.Dir(dir) != filepath.Join(m.Root, "services") {
			return errors.New("refusing to delete outside the services directory")
		}
		return os.RemoveAll(dir)
	}
	return nil
}

func hashOf(v any) string {
	b, _ := json.Marshal(v)
	h := sha256.Sum256(b)
	return hex.EncodeToString(h[:])
}
