# Pro Live on an Android phone

This setup runs the studio server and encoder on your Android phone. A laptop and paid domain are not needed. It requires enough free storage, internet for installation and streaming, and a phone capable of encoding video. iPhone cannot use these Termux instructions.

## Install once

1. Install Termux from its official project page at https://github.com/termux/termux-app#installation .
2. Download **Pro-Live-Android.zip** to your phone's Downloads folder.
3. Open Termux and enter these commands one at a time. Allow storage access when asked.

```sh
pkg update
pkg install nodejs-lts ffmpeg unzip
termux-setup-storage
```

4. Extract the download into Termux storage. Use a new folder if you already have a Pro Live project there.

```sh
mkdir -p ~/pro-live
unzip -n ~/storage/downloads/Pro-Live-Android.zip -d ~/pro-live
cd ~/pro-live
sh 'Start Pro Live.sh'
```

5. Open http://localhost:3000 in Chrome on the same phone. Tap **Add phone camera + voice** and allow camera and microphone access. Tap **Transition to program**. Speak and watch the Audio mixer meter. Tap **Enable audio** if it is suspended.
6. Open each YouTube output in Stream outputs and enter that channel's stream key. Tap **Go live**, select outputs, and start. Check reception in each YouTube Live Control Room. Keep Chrome in the foreground and the phone awake.

## Next time

```sh
cd ~/pro-live
sh 'Start Pro Live.sh'
```

Keep Termux running in the background. Android battery management may stop it, so allow unrestricted battery use for Termux if your phone supports it. Close other demanding apps. Three simultaneous outputs can overheat or overload a phone. Start with one output and check temperature and upload speed. Each output uses a separate encoder.

## Optional second phone camera

Install `cloudflared` in Termux with `pkg install cloudflared`, then restart Pro Live. Open **Phone link** and start the secure link. Scan its QR code on the second phone and connect. The tunnel is temporary and requires internet. Only share the camera invite with trusted people.

## Green screen

Select the camera or video in Sources and tap **Filters**. Enable **Remove background color**. Use **Pick key color** to tap the green background, then adjust Similarity, Edge softness and Spill reduction. Place a background image or video below the camera in Sources to replace the green area.

## Voice and troubleshooting

Use one microphone per speaker to avoid echo. Check the source and master meters while speaking. Mute duplicate microphones and keep the phone speaker away from the mic. The mixer includes voice compression and master peak protection. If sound is missing, check browser microphone permission, tap Enable audio, and ensure the source is visible in Program. The studio does not play its own microphone through the speaker.

If Chrome cannot start live capture, update Chrome and check that it supports canvas capture and MediaRecorder. Browser and device capabilities vary. iPhone can open a private mobile studio link hosted by another server where supported, but the Android-only server setup does not run on iPhone.
