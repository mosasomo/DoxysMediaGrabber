# Doxy's Media Grabber

Hover over an image or video and press `'` to save it to `Pictures\Grabbedmedia`.

## Install
1. **Helper (Windows):** open `Installer` and double-click **Install.bat**. It installs Python if needed, then runs a small server in the background that starts with Windows. No admin rights needed.
2. **Extension:** `chrome://extensions` > turn on **Developer mode** > **Load unpacked** > choose the `extension` folder.

Uninstall: double-click **Installer\Uninstall.bat**. Your downloads are kept.

## Use
- Click the extension icon to choose a mode, change the shortcut, or turn it off.
  - **Hover:** saves what's under the cursor.
  - **Click:** clicks the thumbnail first, then saves the full-size media that opens. **Images only** keeps videos on Hover behavior.
- Outline colours: green = ready, yellow = saving, cyan = saved, red = failed (a message says why).
- The dot next to "Grabber" in the popup: green = helper running, red = not running.

## Folders
| Folder | What it is |
|---|---|
| `extension/` | The Chrome extension |
| `Installer/` | One-click helper install and uninstall, plus the server source |
| `assets/` | Your original avatar icons (private, git-ignored, never shipped) |

The helper is installed to `%LOCALAPPDATA%\DoxysMediaGrabber`, and its log is at `app\logs\server.log`.

Optional settings for the helper (environment variables): `GRABBER_SAVE_PATH` sets a different download folder.

## Build
`powershell -ExecutionPolicy Bypass -File build.ps1` creates `dist/DoxysMediaGrabber-<version>.zip` (installer + extension), e.g. to attach to a GitHub release.
