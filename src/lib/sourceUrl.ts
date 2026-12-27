/// <reference types="vite/client" />
// Where the source of this copy of Snapfold lives.
//
// The AGPL asks anyone who runs a changed copy for other people to offer them its
// source. Running one? Set VITE_SOURCE_URL to your own repository when you build.
//
// Empty shows no link at all. The default is the public repository.
const PUBLIC_REPO = 'https://github.com/n4vx/snapfold'

export const SOURCE_URL: string = (import.meta.env.VITE_SOURCE_URL || PUBLIC_REPO).trim()

/**
 * The Mac app (mac/), built by GitHub from the public repository. It logs in to
 * snapf0ld.app and nowhere else, so another copy of Snapfold does not offer it.
 */
export const MAC_APP = {
  site: 'snapf0ld.app',
  download: `${PUBLIC_REPO}/releases/latest/download/Snapfold.dmg`,
  source: `${PUBLIC_REPO}/tree/main/mac`,
}
