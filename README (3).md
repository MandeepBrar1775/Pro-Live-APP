# Pro Live

Pro Live is a local production studio for composing scenes and streaming to multiple RTMP destinations.

## Use a phone as the studio

Click **Mobile studio** for a private HTTPS link and QR code that open the full studio on a phone. The host server must remain running. The link grants studio control, so keep it private. A phone has its own browser storage and needs its own project and stream-key setup.

For a server running directly on Android, follow **ANDROID-SETUP.md** in the Android download. This uses Termux, Node.js and FFmpeg and does not require a laptop or paid domain. Browser support, battery and encoding speed vary by device. iPhone cannot run the Termux setup.

## Voice

Add a Camera source to capture its microphone when permission is granted, or add a separate Microphone source. Use one microphone per speaker. Transition the source to Program, tap **Enable audio** if needed, and check the source and master meters while speaking. Voice channels use compression and the master has peak protection. Adjust the mixer and master volume to suit the room.

## Start

Double-click **Start Pro Live.cmd** on Windows. The studio opens at http://localhost:3000. Node.js 22 or newer is required. The package includes the Windows x64 encoder, tunnel client and the WebSocket dependency.

Keep the studio tab and terminal open. Keep the studio tab in the foreground during a broadcast.

## Connect a phone quickly

1. Click **Connect phone** or **Phone link** in Pro Live.
2. If no link is active, click **Start phone link** and wait for the QR code.
3. Scan the QR code with the phone and open it in Chrome or Safari.
4. Leave **Fast** selected and tap **Connect camera**. Allow camera access. Microphone access is optional.
5. The source appears in the selected scene. Check the FPS and round-trip time in Sources, position the camera in Preview, then click **Transition to program**.

The fast relay sends JPEG video and optional mono audio over a secure WebSocket through the temporary Cloudflare HTTPS link. It avoids peer-to-peer connection negotiation. Fast mode uses a 720-pixel long edge at up to 12 fps. Standard and HD use higher bandwidth. Quality automatically drops during congestion.

If the camera does not open, check browser camera permission and use the phone's browser instead of an in-app social browser. If the link cannot load on Wi-Fi, try mobile data. Keep the phone screen awake. The invite changes when the tunnel or studio restarts. Share the current QR code only with trusted people. Stop the tunnel when finished.

For a computer camera, choose **Sources → + → Camera** and allow browser access. Local camera video does not require microphone permission. Add a separate **Microphone** source for local sound.

## Video filters

Select a camera, phone, screen, image, video or browser source and click **Filters**. Enable **Remove background color** for green screen, choose Green, Blue or a custom key color, or use **Pick key color** on the preview. Adjust Similarity, Edge softness and Spill reduction until the background disappears. Brightness, Contrast and Saturation are also available. Changes apply immediately to every scene using that source and to Program. Add a background source below the keyed source to replace the removed area.

## Scenes and sources

Use **+** in Scenes to create scenes and **+** in Sources to add cameras, screens, microphones, images, videos, audio, text, colors, browser pages and phones. Drag sources in Preview, resize using the handles, and use Properties for exact positioning, crop, rotation and opacity. Use Cut or Fade to send Preview to Program.

Projects and local media are saved in browser storage. Reconnect device sources after reloading. Stream keys stay in memory and must be entered again after reloading.

## YouTube outputs

Set up each of the three YouTube outputs with its own server URL and stream key from the channel's Live Control Room. Click **Go live**, select the configured outputs, and start the broadcast. Streaming uses Program. Check each channel's Live Control Room for reception.

## Tools

The included FFmpeg 9.1 Gyan essentials Windows build is GPLv3. License and build details are in `tools/FFmpeg-LICENSE.txt` and `tools/FFmpeg-build-README.txt`. Corresponding source is at https://github.com/FFmpeg/FFmpeg/commit/74e4393595 .

Cloudflared is Apache 2.0. Its license is in `tools/cloudflared-LICENSE.txt` and source is at https://github.com/cloudflare/cloudflared . Quick Tunnels are temporary and have no uptime guarantee.

Set `FFMPEG_PATH`, `CLOUDFLARED_PATH`, `BROWSER_PATH` or `PORT` to override defaults. Browser sources require Edge or Chrome and run in a separate temporary profile. Browser-source audio is not captured.

Run `npm test` to check the server and camera relay. If the bundled dependencies are absent, run `npm install` first.
