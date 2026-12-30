package fswalk

import (
	"os"
	"path"
)

// Opener opens many files below a root, keeping the last folder open. Opening "plugins/x/data/y.yml" through an os.Root
// resolves every folder on the way again, which was a third of the time of backing up a server with many small files.
// Files are still confined to the root. It is not safe for concurrent use.
type Opener struct {
	root, sub *os.Root
	dir       string
}

func NewOpener(root *os.Root) *Opener { return &Opener{root: root} }

// Open opens the file at the slash-separated path p below the root.
func (o *Opener) Open(p string) (*os.File, error) {
	dir := path.Dir(p)
	if dir == "." {
		return o.root.Open(p)
	}
	if o.sub == nil || o.dir != dir {
		o.Close()
		sub, err := o.root.OpenRoot(dir)
		if err != nil {
			return nil, err
		}
		o.sub, o.dir = sub, dir
	}
	f, err := o.sub.Open(path.Base(p))
	if err != nil { // a link that leaves this folder but not the root is still allowed
		return o.root.Open(p)
	}
	return f, nil
}

// Close closes the folder held open. The root stays open.
func (o *Opener) Close() {
	if o.sub != nil {
		o.sub.Close()
		o.sub = nil
	}
}
