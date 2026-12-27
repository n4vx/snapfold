// Rebuild the notebook's search index from the files on disk.
//
// The index is derived and disposable: this is the answer to any doubt about
// it, and it is why .coach/ can stay plain text the user edits by hand.
//
//   node scripts/coach-reindex.mjs
import { reindex, stats } from '../server/coach/search.mjs'

const t0 = Date.now()
const n = reindex()
const s = stats()
console.log(
  `indexed ${n} documents in ${Date.now() - t0}ms — ${s.byKind.map(k => `${k.n} ${k.kind}`).join(', ') || 'nothing found'}`
)
