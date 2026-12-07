/**
 * The Android host constrains its WebView viewport to the real system-bar and
 * display-cutout insets before the document paints. Mark that viewport early
 * so shared CSS does not reserve the same safe area a second time. Browsers
 * and installed PWAs keep their own CSS env(safe-area-inset-*) behavior.
 */
const nativeShellInit = `
(function() {
  try {
    if (navigator.userAgent.indexOf('AlbarqueAndroid/') !== -1) {
      document.documentElement.setAttribute('data-native-insets', 'root-padded');
    }
  } catch (_) { }
})();
`;

export default function NativeShellInitScript() {
  return <script dangerouslySetInnerHTML={{ __html: nativeShellInit }} />;
}
