package storage

import (
	"context"
	"os"
	"path/filepath"
	"sort"
	"sync/atomic"
	"syscall"
)

// Node is one measured folder or file.
type Node struct {
	Name       string  `json:"name"`
	Path       string  `json:"path"`
	Type       string  `json:"type"` // dir | file | mount (a different filesystem, not entered)
	Bytes      int64   `json:"bytes"`
	Files      int64   `json:"files"`
	Unreadable int     `json:"unreadable,omitempty"` // folders this user may not open: the size is then a lower bound
	Partial    bool    `json:"partial,omitempty"`    // the walk was cut short (time or file limit)
	Children   []*Node `json:"children,omitempty"`
	RestItems  int     `json:"restItems,omitempty"` // smaller entries not listed in Children
	RestBytes  int64   `json:"restBytes,omitempty"`
}

type inoKey struct{ dev, ino uint64 }

// Walker measures folders without following links, without crossing into other filesystems and with hard limits.
type Walker struct {
	ctx      context.Context
	maxFiles int64
	keep     int
	seen     atomic.Int64
	hard     map[inoKey]struct{}
	known    map[string]Node
}

// NewWalker: maxFiles caps how many directory entries are looked at; keep is how many children each listed folder shows.
func NewWalker(ctx context.Context, maxFiles int64, keep int) *Walker {
	return &Walker{ctx: ctx, maxFiles: maxFiles, keep: keep, hard: map[inoKey]struct{}{}, known: map[string]Node{}}
}

// Known records the size of a folder this user cannot open but whose contents were measured another way (the disk
// limit images); a later walk that meets it uses these numbers instead of counting the folder as unreadable.
func (w *Walker) Known(path string, bytes, files int64) {
	w.known[filepath.Clean(path)] = Node{Bytes: bytes, Files: files}
}

// Seen is the number of entries looked at so far (for progress).
func (w *Walker) Seen() int64 { return w.seen.Load() }

func (w *Walker) stopped() bool { return w.ctx.Err() != nil || w.seen.Load() > w.maxFiles }

// allocated is what a file occupies on disk; a hard-linked file is counted the first time it is met.
func (w *Walker) allocated(st *syscall.Stat_t) int64 {
	if st.Nlink > 1 {
		k := inoKey{uint64(st.Dev), uint64(st.Ino)}
		if _, dup := w.hard[k]; dup {
			return 0
		}
		if len(w.hard) < 2_000_000 {
			w.hard[k] = struct{}{}
		}
	}
	return st.Blocks * 512
}

// Measure walks path (which may itself be a mount point) and lists children down to maxDepth levels.
func (w *Walker) Measure(path string, maxDepth int) *Node {
	var st syscall.Stat_t
	n := &Node{Name: filepath.Base(path), Path: path, Type: "dir"}
	if err := syscall.Lstat(path, &st); err != nil {
		n.Unreadable++
		return n
	}
	if st.Mode&syscall.S_IFMT != syscall.S_IFDIR {
		n.Type, n.Files, n.Bytes = "file", 1, w.allocated(&st)
		return n
	}
	w.measureInto(n, uint64(st.Dev), 0, maxDepth)
	n.Bytes += st.Blocks * 512
	w.sortAndTrim(n)
	return n
}

// measureInto fills n (an already created folder node) with the contents of n.Path.
func (w *Walker) measureInto(n *Node, dev uint64, depth, maxDepth int) {
	if w.stopped() {
		n.Partial = true
		return
	}
	d, err := os.OpenFile(n.Path, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_DIRECTORY|syscall.O_NONBLOCK, 0)
	if err != nil {
		if k, ok := w.known[filepath.Clean(n.Path)]; ok {
			n.Bytes += k.Bytes
			n.Files += k.Files
			return
		}
		n.Unreadable++
		return
	}
	ents, err := d.ReadDir(-1)
	d.Close()
	if err != nil && len(ents) == 0 {
		n.Unreadable++
		return
	}
	for _, e := range ents {
		if w.stopped() {
			n.Partial = true
			break
		}
		p := filepath.Join(n.Path, e.Name())
		var st syscall.Stat_t
		if syscall.Lstat(p, &st) != nil {
			continue
		}
		w.seen.Add(1)
		switch st.Mode & syscall.S_IFMT {
		case syscall.S_IFDIR:
			if uint64(st.Dev) != dev {
				if depth < maxDepth {
					n.Children = append(n.Children, &Node{Name: e.Name(), Path: p, Type: "mount"})
				}
				continue
			}
			c := &Node{Name: e.Name(), Path: p, Type: "dir"}
			w.measureInto(c, dev, depth+1, maxDepth)
			c.Bytes += st.Blocks * 512
			n.Bytes += c.Bytes
			n.Files += c.Files
			n.Unreadable += c.Unreadable
			n.Partial = n.Partial || c.Partial
			if depth < maxDepth {
				w.sortAndTrim(c)
				n.Children = append(n.Children, c)
			}
		case syscall.S_IFREG:
			b := w.allocated(&st)
			n.Bytes += b
			n.Files++
			if depth < maxDepth {
				n.Children = append(n.Children, &Node{Name: e.Name(), Path: p, Type: "file", Bytes: b, Files: 1})
			}
		default: // links, sockets, devices: the entry itself takes next to nothing
			n.Bytes += st.Blocks * 512
		}
	}
}

// sortAndTrim keeps the largest children and folds the rest into RestItems/RestBytes.
func (w *Walker) sortAndTrim(n *Node) {
	sort.Slice(n.Children, func(i, j int) bool { return n.Children[i].Bytes > n.Children[j].Bytes })
	if len(n.Children) > w.keep {
		for _, c := range n.Children[w.keep:] {
			n.RestItems++
			n.RestBytes += c.Bytes
		}
		n.Children = n.Children[:w.keep]
	}
}
