/// <reference types="vite/client" />
// Where the source of this copy of Snapfold lives.
//
// The AGPL asks anyone who runs a changed copy for other people to offer them its
// source. Running one? Set VITE_SOURCE_URL to your own repository when you build.
//
// Empty shows no link at all. The default is the public repository.
const PUBLIC_REPO = 'https://github.com/n4vx/snapfold'

export const SOURCE_URL: string = (import.meta.env.VITE_SOURCE_URL || PUBLIC_REPO).trim()
