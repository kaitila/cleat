// The slides' scale, set before the first paint, so this one is a plain script in the head (D0092). A slide
// is drawn at 1920 by 1080 and scaled by --k to fit the window whole; --ox and --oy are what is left over
// at each side and above and below, in the slide's own pixels, for its ground and pictures to fill.
// On a phone (phone.css) the canvas is 780 wide and as tall as it needs to be.
const phone = matchMedia("(max-width: 600px), (max-width: 900px) and (orientation: portrait)");
function fit() {
  const root = document.documentElement;
  const wide = root.clientWidth;
  const high = innerHeight;
  const k = phone.matches ? wide / 780 : Math.min(wide / 1920, high / 1080);
  const spare = phone.matches ? [0, 0] : [(wide / k - 1920) / 2, (high / k - 1080) / 2];
  root.style.setProperty("--k", String(k));
  root.style.setProperty("--ox", `${spare[0]}px`);
  root.style.setProperty("--oy", `${spare[1]}px`);
}
fit();
