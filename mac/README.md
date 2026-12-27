# Snapfold for Mac

A spade in the menu bar that uploads new Winamax hands to your Snapfold account.

## Install

1. Open `Snapfold.dmg` and drag Snapfold into Applications.
2. Open Snapfold. macOS says it cannot check the app, because Snapfold does not
   pay for an Apple developer account. Click **Done**.
3. Open **System Settings → Privacy & Security**, scroll down to the line about
   Snapfold and click **Open Anyway**. You do this once per version.
4. Log in with your Snapfold email and the 6-digit code.

## What it does

- Reads one folder: `~/Library/Application Support/winamax/documents/accounts`,
  and in it only the `.txt` files in each account's `history` folder.
- Sends the ones your account does not have to `https://snapf0ld.app`, and
  nothing else anywhere.
- Does this only when you click **Sync now**. The rest of the time it does
  nothing at all: no timer, no watching the folder.
- Keeps your login in `~/Library/Application Support/Snapfold/session`, readable
  only by your Mac user. "Log out" deletes it.

## Check it, or build it yourself

The code is `Sources/`, under 600 lines. The download is built by GitHub from
this repository (`.github/workflows/mac-app.yml`), not on anyone's computer, and
GitHub signs a record of that:

```sh
gh attestation verify Snapfold.dmg --repo n4vx/snapfold
```

To build your own, with Apple's command line tools and Node installed:

```sh
bash mac/build.sh --test
```

To release: raise `VERSION`, then push a tag `mac-v<version>` to the public repository.
