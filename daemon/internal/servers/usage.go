package servers

import (
	"context"
	"fmt"
	"io/fs"
	"path"
	"sort"
	"sync/atomic"
	"time"

	"github.com/xii69/enderite/daemon/internal/fswalk"
)

// UsageEntry is one item directly inside the folder that was measured.
type UsageEntry struct {
	Name  string `json:"name"`
	Type  string `json:"type"` // file | dir
	Bytes int64  `json:"bytes"`
	Files int64  `json:"files"`
}

// Usage is the disk use of a folder, split by its direct children, largest first.
type Usage struct {
	Path    string       `json:"path"`
	Bytes   int64        `json:"bytes"`
	Files   int64        `json:"files"`
	Entries []UsageEntry `json:"entries"`
	// Truncated is true when the walk stopped early (too many files or too slow); the sizes are then lower bounds.
	Truncated bool `json:"truncated"`
}

const (
	usageMaxFiles = 2_000_000
	usageTimeout  = 25 * time.Second
	usageMaxRows  = 200
)

// DiskUsage measures rel (a folder inside the server's data directory) and every direct child of it.
// Only regular files count, like the quota check; symbolic links are not followed.
func (m *Manager) DiskUsage(ctx context.Context, id, rel string) (*Usage, error) {
	rel, err := CleanPath(rel)
	if err != nil {
		return nil, err
	}
	root, err := m.openRoot(id)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	fsys := root.FS()
	st, err := fs.Stat(fsys, rel)
	if err != nil {
		return nil, wrapFS(err)
	}
	if !st.IsDir() {
		return nil, fmt.Errorf("%w: not a directory", ErrInvalidPath)
	}
	ctx, cancel := context.WithTimeout(ctx, usageTimeout)
	defer cancel()
	children, err := fs.ReadDir(fsys, rel)
	if err != nil {
		return nil, wrapFS(err)
	}
	u := &Usage{Path: rel, Entries: []UsageEntry{}}
	var seen int64
	for _, c := range children {
		if err := ctx.Err(); err != nil {
			u.Truncated = true
			break
		}
		e := UsageEntry{Name: c.Name()}
		p := path.Join(rel, c.Name())
		switch {
		case c.Type().IsRegular():
			e.Type = "file"
			if info, err := c.Info(); err == nil {
				e.Bytes, e.Files = info.Size(), 1
			}
			seen++
		case c.IsDir():
			e.Type = "dir"
			var size, files atomic.Int64
			var cut atomic.Bool
			fswalk.Files(fsys, p, func() bool {
				if ctx.Err() != nil || seen+files.Load() > usageMaxFiles {
					cut.Store(true)
				}
				return cut.Load()
			}, func(d fs.DirEntry) {
				if info, err := d.Info(); err == nil {
					size.Add(info.Size())
					files.Add(1)
				}
			})
			e.Bytes, e.Files = size.Load(), files.Load()
			seen += e.Files
			u.Truncated = u.Truncated || cut.Load()
		default:
			continue // links and special files take no space worth reporting
		}
		u.Bytes += e.Bytes
		u.Files += e.Files
		u.Entries = append(u.Entries, e)
	}
	sort.Slice(u.Entries, func(i, j int) bool {
		if u.Entries[i].Bytes != u.Entries[j].Bytes {
			return u.Entries[i].Bytes > u.Entries[j].Bytes
		}
		return u.Entries[i].Name < u.Entries[j].Name
	})
	if len(u.Entries) > usageMaxRows {
		u.Entries = u.Entries[:usageMaxRows]
	}
	return u, nil
}
