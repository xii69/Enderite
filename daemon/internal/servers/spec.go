// Package servers manages Minecraft server containers and their data directories.
package servers

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net"
	"regexp"
	"strings"
)

const (
	DataMount = "/data"
	MaxPorts  = 16
)

// Spec is the desired container configuration sent by the panel. Everything is validated here (defence in depth:
// the API validates too) because the daemon is the last line before Docker.
type Spec struct {
	Image          string            `json:"image"`
	Cmd            []string          `json:"cmd"`
	Env            map[string]string `json:"env"`
	MemoryMB       int64             `json:"memoryMb"`
	SwapMB         int64             `json:"swapMb"`
	CPUPercent     int64             `json:"cpuPercent"` // 100 = one full core
	DiskMB         int64             `json:"diskMb"`
	Ports          []PortBinding     `json:"ports"`
	StopTimeoutSec int               `json:"stopTimeoutSec"`
	Networks       []NetAttach       `json:"networks"`
	// JavaRuntime is the id of a managed runtime (see javart.go). It is mounted read-only at /opt/java and put first in
	// PATH, so `java` resolves to it instead of the image's own.
	JavaRuntime string `json:"javaRuntime,omitempty"`
	// TmpMB is the size of the memory-backed /tmp (0 = DefaultTmpMB). It counts against the container's memory limit.
	TmpMB int64 `json:"tmpMb,omitempty"`
	// Fonts asks for an image with fontconfig, FreeType and a base font set (plugins that draw with java.awt need them; the
	// stock Java images have none). The daemon builds a derived image once per base image; see fonts.go.
	Fonts bool `json:"fonts,omitempty"`
	// App marks a plain Java program (not a Minecraft server). Enderite does not manage its port or address, so the program may be
	// given options such as --port and --host (protocol 17). It changes nothing else.
	App bool `json:"app,omitempty"`
	// ReadyPattern is a regular expression (Go/RE2 syntax) for the console line that means "the server is up". Empty = the usual
	// `Done (` line. Some forks print something else, or so much after it that the line scrolls out of view (protocol 18).
	ReadyPattern string `json:"readyPattern,omitempty"`
}

// DefaultTmpMB is the /tmp size when the API does not say (older API versions).
const DefaultTmpMB = 128

// containerLayout versions how a container is built (mounts, security options). It is part of the spec hash, so a daemon that
// changes the layout recreates every container the next time it is started instead of keeping the old one. 2: /tmp can execute
// native libraries (it was mounted noexec, which broke JNA and Netty's native transports) and has a configurable size.
const containerLayout = 2

func (s *Spec) tmpMB() int64 {
	if s.TmpMB <= 0 {
		return DefaultTmpMB
	}
	return s.TmpMB
}

// NetAttach joins the container to a managed user-defined network (in addition to the default bridge, which keeps
// published ports and outbound access working). The container name is always resolvable; Aliases add more names.
type NetAttach struct {
	ID      string   `json:"id"` // network UUID; the Docker name is derived (NetworkName)
	Aliases []string `json:"aliases"`
}

const MaxNetworks = 8

var aliasRe = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,62}$`)

// NetworkName is derived from the network id only (never from user text).
func NetworkName(id string) string { return "enderite-net-" + id }

type PortBinding struct {
	HostIP        string `json:"hostIp"`
	HostPort      int    `json:"hostPort"`
	ContainerPort int    `json:"containerPort"`
	Protocol      string `json:"protocol"` // tcp | udp
}

var (
	imageRe  = regexp.MustCompile(`^[a-z0-9][a-z0-9._/-]{0,127}(:[A-Za-z0-9][A-Za-z0-9._-]{0,127})?$`)
	envKeyRe = regexp.MustCompile(`^[A-Z_][A-Z0-9_]{0,63}$`)
	envValRe = regexp.MustCompile(`^[A-Za-z0-9_./:@+,=-]{0,256}$`)
	jarRe    = regexp.MustCompile(`^[A-Za-z0-9._-]{1,100}\.jar$`)
	// Forge and NeoForge (1.17+) start from an argument file their installer writes under libraries/.
	argFileRe = regexp.MustCompile(`^libraries/[A-Za-z0-9._+/-]{1,200}/(unix|win)_args\.txt$`)
	xmxRe     = regexp.MustCompile(`^-X(ms|mx)[0-9]{1,6}[MG]$`)
	xssRe     = regexp.MustCompile(`^-Xss[0-9]{1,5}[kKmM]$`)
	xxRe      = regexp.MustCompile(`^-XX:[+-]?[A-Za-z0-9_]{1,64}(=[A-Za-z0-9_.:-]{1,64})?$`)
	sysPropRe = regexp.MustCompile(`^-D[A-Za-z0-9_.-]{1,100}=[A-Za-z0-9_./:@+,-]{0,200}$`)
	modsRe    = regexp.MustCompile(`^--add-modules=[A-Za-z0-9_.,]{1,200}$`)
	// agentRe: -javaagent with a plain jar file name that lives in the server's own data directory (the working directory),
	// no path and no agent options. Code in that jar could equally be shipped as a plugin, so it grants nothing a plugin lacks.
	agentRe = regexp.MustCompile(`^-javaagent:[A-Za-z0-9][A-Za-z0-9._+-]{0,99}\.jar$`)
	idRe    = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)
	// Program arguments after the jar: options of the Minecraft server itself (--forceUpgrade, --world-dir=worlds, ...).
	// Never shell syntax, never absolute paths, never "..".
	progOptRe = regexp.MustCompile(`^--?[A-Za-z][A-Za-z0-9._-]{0,40}(=[A-Za-z0-9_.:+@,-][A-Za-z0-9_.:+@,/-]{0,99})?$`)
	progValRe = regexp.MustCompile(`^[A-Za-z0-9_.+@,][A-Za-z0-9_.:+@,/-]{0,99}$`)
)

// MaxProgramArgs bounds the arguments after the jar (the trailing nogui included).
const MaxProgramArgs = 16

// Options Enderite itself controls: the container port and bind address are fixed.
var forbiddenProgOpt = map[string]bool{"-p": true, "--port": true, "--server-port": true, "--serverport": true, "-h": true, "--host": true, "--hostname": true, "--server-ip": true, "--bind": true}

func validProgramArg(a string, app bool) bool {
	if strings.Contains(a, "..") {
		return false
	}
	name := strings.ToLower(strings.SplitN(a, "=", 2)[0])
	if !app && forbiddenProgOpt[name] {
		return false
	}
	return progOptRe.MatchString(a) || progValRe.MatchString(a)
}

// -XX options that execute commands or load arbitrary option files.
var forbiddenXX = []string{"OnError", "OnOutOfMemoryError", "Flags", "VMOptionsFile", "SuppressFatalErrorMessage"}

// Environment variables that inject agents/options into the JVM or the dynamic loader.
var forbiddenEnv = map[string]bool{
	"LD_PRELOAD": true, "LD_LIBRARY_PATH": true, "JAVA_TOOL_OPTIONS": true, "JDK_JAVA_OPTIONS": true,
	"_JAVA_OPTIONS": true, "JAVA_OPTS": true, "CLASSPATH": true, "PATH": true, "LD_AUDIT": true,
}

func ValidID(id string) bool { return idRe.MatchString(id) }

// ValidLaunchTarget reports whether name is a JAR in the server directory or an installer-written argument file.
func ValidLaunchTarget(name string) bool {
	if jarRe.MatchString(name) {
		return true
	}
	if !argFileRe.MatchString(name) {
		return false
	}
	for _, part := range strings.Split(name, "/") {
		if part == "" || part == ".." || part == "." {
			return false
		}
	}
	return true
}

// ValidateCmd allows exactly: java [safe JVM flags] (-jar <name>.jar | @libraries/.../unix_args.txt) [nogui].
// No shell, no arbitrary binaries.
func ValidateCmd(cmd []string) error { return validateCmd(cmd, false) }

// validateCmd is ValidateCmd; app allows the port and address options after the jar.
func validateCmd(cmd []string, app bool) error {
	if len(cmd) < 2 || cmd[0] != "java" {
		return fmt.Errorf("cmd must start with java and include -jar <file>.jar or an argument file")
	}
	sawJar := false
	for i := 1; i < len(cmd); i++ {
		a := cmd[i]
		switch {
		case a == "-jar":
			if i+1 >= len(cmd) || !jarRe.MatchString(cmd[i+1]) {
				return fmt.Errorf("invalid jar name after -jar")
			}
			sawJar = true
			i++
		case strings.HasPrefix(a, "@"):
			if sawJar || !ValidLaunchTarget(a[1:]) {
				return fmt.Errorf("invalid argument file %q", a)
			}
			sawJar = true
		case a == "nogui":
			if !sawJar {
				return fmt.Errorf("nogui must follow the jar")
			}
		case sawJar:
			if !validProgramArg(a, app) || len(cmd)-i > MaxProgramArgs {
				return fmt.Errorf("argument after the jar is not allowed: %q", a)
			}
		case xmxRe.MatchString(a), xssRe.MatchString(a), sysPropRe.MatchString(a), modsRe.MatchString(a), agentRe.MatchString(a) && !strings.Contains(a, ".."):
		case xxRe.MatchString(a):
			name := strings.TrimLeft(strings.SplitN(a[4:], "=", 2)[0], "+-")
			for _, f := range forbiddenXX {
				if strings.EqualFold(name, f) {
					return fmt.Errorf("JVM option %q is not allowed", a)
				}
			}
		default:
			return fmt.Errorf("JVM argument %q is not allowed", a)
		}
	}
	if !sawJar {
		return fmt.Errorf("cmd must include -jar <file>.jar or an argument file")
	}
	return nil
}

func (s *Spec) Validate() error {
	if !imageRe.MatchString(s.Image) {
		return fmt.Errorf("invalid image reference")
	}
	if err := validateCmd(s.Cmd, s.App); err != nil {
		return err
	}
	for k, v := range s.Env {
		if !envKeyRe.MatchString(k) || forbiddenEnv[k] {
			return fmt.Errorf("environment variable %q is not allowed", k)
		}
		if !envValRe.MatchString(v) {
			return fmt.Errorf("invalid value for environment variable %q", k)
		}
	}
	if s.MemoryMB < 256 || s.MemoryMB > 1<<20 {
		return fmt.Errorf("memoryMb must be between 256 and 1048576")
	}
	if s.SwapMB < 0 || s.SwapMB > 1<<20 {
		return fmt.Errorf("swapMb out of range")
	}
	if s.CPUPercent < 10 || s.CPUPercent > 6400 {
		return fmt.Errorf("cpuPercent must be between 10 and 6400")
	}
	if s.DiskMB < 128 {
		return fmt.Errorf("diskMb must be at least 128")
	}
	if len(s.Ports) > MaxPorts {
		return fmt.Errorf("too many ports")
	}
	seen := map[string]bool{}
	for _, p := range s.Ports {
		if p.Protocol != "tcp" && p.Protocol != "udp" {
			return fmt.Errorf("port protocol must be tcp or udp")
		}
		if p.ContainerPort < 1 || p.ContainerPort > 65535 || p.HostPort < 1 || p.HostPort > 65535 {
			return fmt.Errorf("port out of range")
		}
		if net.ParseIP(p.HostIP) == nil {
			return fmt.Errorf("hostIp %q is not an IP address", p.HostIP)
		}
		k := fmt.Sprintf("%s/%d", p.Protocol, p.ContainerPort)
		if seen[k] {
			return fmt.Errorf("duplicate container port %s", k)
		}
		seen[k] = true
	}
	if len(s.Networks) > MaxNetworks {
		return fmt.Errorf("too many networks")
	}
	seenNet := map[string]bool{}
	for _, n := range s.Networks {
		if !ValidID(n.ID) || seenNet[n.ID] {
			return fmt.Errorf("invalid or duplicate network id")
		}
		seenNet[n.ID] = true
		if len(n.Aliases) > 8 {
			return fmt.Errorf("too many aliases")
		}
		for _, a := range n.Aliases {
			if !aliasRe.MatchString(a) {
				return fmt.Errorf("alias %q is not a valid DNS label", a)
			}
		}
	}
	if s.TmpMB != 0 && (s.TmpMB < 16 || s.TmpMB > 1024) {
		return fmt.Errorf("tmpMb must be between 16 and 1024")
	}
	if s.StopTimeoutSec < 0 || s.StopTimeoutSec > 600 {
		return fmt.Errorf("stopTimeoutSec out of range")
	}
	if _, err := readyMatcher(s.ReadyPattern); err != nil {
		return err
	}
	if s.JavaRuntime != "" && !ValidID(s.JavaRuntime) {
		return fmt.Errorf("invalid javaRuntime id")
	}
	return nil
}

// ContainerName is derived from the server id only (never from user text).
func ContainerName(id string) string { return "enderite-" + id }

// ContainerConfig builds the Docker Engine create request. Hardening: all capabilities dropped, no-new-privileges,
// read-only root filesystem (only /data and a tmpfs /tmp are writable), PID limit, no privileged mode, no host
// namespaces, only the explicitly requested ports published.
func ContainerConfig(id, nodeID, dataDir, javaDir, user string, s *Spec) map[string]any {
	env := []string{}
	for k, v := range s.Env {
		env = append(env, k+"="+v)
	}
	binds := []string{dataDir + ":" + DataMount + ":rw"}
	if s.JavaRuntime != "" {
		binds = append(binds, javaDir+":"+JavaMount+":ro")
		env = append(env, "JAVA_HOME="+JavaMount, "PATH="+JavaMount+"/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin")
	}
	exposed := map[string]any{}
	bindings := map[string]any{}
	for _, p := range s.Ports {
		key := fmt.Sprintf("%d/%s", p.ContainerPort, p.Protocol)
		exposed[key] = struct{}{}
		bindings[key] = []map[string]string{{"HostIp": p.HostIP, "HostPort": fmt.Sprint(p.HostPort)}}
	}
	timeout := s.StopTimeoutSec
	if timeout == 0 {
		timeout = 30
	}
	mem := s.MemoryMB * 1024 * 1024
	return map[string]any{
		"Image":        s.Image,
		"Cmd":          s.Cmd,
		"Env":          env,
		"WorkingDir":   DataMount,
		"User":         user,
		"OpenStdin":    true, // keeps stdin open for the console (attached in a later phase)
		"Tty":          false,
		"StopTimeout":  timeout,
		"ExposedPorts": exposed,
		"Labels": map[string]string{
			"enderite.managed": "true", "enderite.server": id, "enderite.node": nodeID,
			"enderite.disk_mb": fmt.Sprint(s.DiskMB), "enderite.stop_timeout": fmt.Sprint(timeout), "enderite.spec_hash": s.Hash(dataDir, user),
			"enderite.ready_pattern": s.ReadyPattern,
		},
		"HostConfig": map[string]any{
			"Binds":          binds,
			"Memory":         mem,
			"MemorySwap":     mem + s.SwapMB*1024*1024, // == Memory when swapMb is 0 → swap disabled
			"NanoCpus":       s.CPUPercent * 10_000_000,
			"PidsLimit":      int64(1024),
			"CapDrop":        []string{"ALL"},
			"SecurityOpt":    []string{"no-new-privileges:true"},
			"ReadonlyRootfs": true,
			// exec: the JVM unpacks native libraries (JNA, Netty epoll, Velocity's compression and encryption) here and maps them
			// executable. Docker mounts tmpfs noexec unless asked, which made them fail to load. The root filesystem is read-only,
			// every capability is dropped and no-new-privileges is set, so this grants nothing beyond running code the server
			// itself wrote to /tmp.
			"Tmpfs":         map[string]string{"/tmp": fmt.Sprintf("rw,nosuid,nodev,exec,size=%dm", s.tmpMB())},
			"Privileged":    false,
			"Init":          true,
			"PortBindings":  bindings,
			"RestartPolicy": map[string]any{"Name": "no"},
			"LogConfig":     map[string]any{"Type": "json-file", "Config": map[string]string{"max-size": "10m", "max-file": "3"}},
		},
	}
}

// Hash identifies the effective container configuration; an unchanged spec never recreates a container.
func (s *Spec) Hash(dataDir, user string) string {
	b, _ := json.Marshal(struct {
		S      *Spec
		Dir    string
		User   string
		Layout int
	}{s, dataDir, user, containerLayout})
	h := sha256.Sum256(b)
	return hex.EncodeToString(h[:])
}
