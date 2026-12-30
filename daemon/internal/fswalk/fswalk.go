// Package fswalk walks large folders with several goroutines: a server folder can hold hundreds of thousands of files, and
// one stat after another is what made size checks slow.
package fswalk

import (
	"io/fs"
	"runtime"
	"sync"
	"sync/atomic"
)

// workers stays small on purpose: the node's cores belong to the game servers.
var workers = min(4, max(2, runtime.NumCPU()))

// Files calls file for every regular file below dir (symbolic links are not followed). file runs concurrently. Folders that
// cannot be read are skipped. It stops early once stop returns true, and returns after every goroutine has finished.
func Files(fsys fs.FS, dir string, stop func() bool, file func(fs.DirEntry)) {
	Entries(fsys, dir, stop, func(_ string, e fs.DirEntry) bool {
		if e.Type().IsRegular() {
			file(e)
		}
		return true
	})
}

// Entries is Files for everything below dir: folders, files, links and the rest, each with its path in fsys. A folder is
// only entered when entry returns true for it.
func Entries(fsys fs.FS, dir string, stop func() bool, entry func(string, fs.DirEntry) bool) {
	var wg sync.WaitGroup
	slots := make(chan struct{}, workers-1)
	var stopped atomic.Bool
	var walk func(string)
	walk = func(p string) {
		if stopped.Load() {
			return
		}
		if stop != nil && stop() {
			stopped.Store(true)
			return
		}
		entries, _ := fs.ReadDir(fsys, p) // a partial listing is still counted
		for _, e := range entries {
			sub := e.Name()
			if p != "." {
				sub = p + "/" + sub
			}
			if !entry(sub, e) || !e.IsDir() {
				continue
			}
			select {
			case slots <- struct{}{}:
				wg.Add(1)
				go func() {
					defer func() { <-slots; wg.Done() }()
					walk(sub)
				}()
			default:
				walk(sub)
			}
		}
	}
	walk(dir)
	wg.Wait()
}
