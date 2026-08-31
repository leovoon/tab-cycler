// Media-playback watchdog.
// The tabs API only exposes "audible" (sound output), so a tab playing a
// *muted* video looks identical to an idle tab to the background sweep. This
// script watches the actual <video> element and pings the background worker
// whenever playback is genuinely running, so Auto Close Tabs never closes a
// tab that is still playing a video.

const PLAYING_CHECK_MS = 5000;

function isPlaying() {
  const videos = document.querySelectorAll("video");
  for (const v of videos) {
    // readyState >= 2 (HAVE_CURRENT_DATA) means real frames/audio are present.
    if (!v.paused && !v.ended && v.readyState >= 2) return true;
  }
  return false;
}

setInterval(() => {
  if (isPlaying()) {
    chrome.runtime.sendMessage({ type: "mediaPlaying" }).catch(() => {});
  }
}, PLAYING_CHECK_MS);
