# Android simulator

The Android emulator beside the chat: people watch and use the app an agent builds, live and together, and send it
annotated feedback; agents start the emulator, install and launch apps, look at the screen, tap and type.
It should work with any Android app: how the app is built is the project's business, not the plugin's.

The simulator beside the chat:

![Android simulator view in Pi Roam](assets/app%20pane.png)

Annotate the screen and send feedback to the agent:

![Annotated simulator screen and feedback form](assets/comment.png)

Only tested on Linux, the SDK discovery could fall over on other platforms but it tries it's best. 🙃

## What it needs

Install the plugin on the machine running Pi Roam:

```sh
pi-roam plugin install git:github.com/narkaTee/pi-roam-android
```

It also needs:

- An Android SDK with the emulator and a virtual device on the machine Pi runs on (Android Studio installs both), found
  by `ANDROID_HOME`, `ANDROID_SDK_ROOT` or at `~/Android/Sdk` (macOS: `~/Library/Android/sdk`; Windows:
  `%LOCALAPPDATA%\Android\Sdk`). Windows support is intended but has not been tested end to end.
- A browser with WebCodecs, on https or localhost.
- From another computer or a phone: Pi's remote access (Global, Radius connection). A slow connection gets fewer frames.

The emulator runs without a window and keeps running when the plugin reloads or Pi restarts; one that Android Studio
started is used as it is. The screen comes from [scrcpy](https://github.com/Genymobile/scrcpy)'s server
(`vendor/scrcpy`, Apache-2.0).

## What it adds

- **Android simulator** (kind `narkatee.android.simulator`): one virtual device of the machine Pi runs on. Make one in a
  project ("+ New") and every session of the project shows the same device. Its view has the live screen, the Back, Home
  and Recent apps buttons, who is watching (marked while they use it), **Send feedback** and **Turn off**.
- **Feedback**: a picture of the screen to draw on, with a note. It goes to the agent of the session the simulator is
  opened in, with the app in front and its errors of the last five minutes.

## Who may do what

| Role | Simulator |
| --- | --- |
| Viewer | Watch; send feedback, if they may message the session's agent |
| Participant | Also tap and type |
| Editor | Also start it, turn it off, install and open apps (needs Use on This device too) |

A session's agents may run a simulator from Participant up; starting it and installing also need their Work on This
device. Everyone who may watch sees everything on the device: don't sign in to personal accounts there.

## For agents

`narkatee__android__simulator`: `make`, `start`, `stop`, `install`, `launch`, `screenshot`, `elements`, `input`, `logs`
and `feedback`. `api("narkatee__android__simulator")` describes them.

## Develop

```sh
npm install --ignore-scripts
npm run format
npm run check
npm test            # on a fake Android SDK (test/fake-sdk): never touches this machine's devices
npm run test:page   # in Chrome or Chromium (CHROMIUM_BIN names one it doesn't find)
```

The scripts need the Node version Pi runs on (`engines` in `package.json`). `NARKATEE_SHOTS=<folder>` keeps pictures of
the views from `test:page`.
