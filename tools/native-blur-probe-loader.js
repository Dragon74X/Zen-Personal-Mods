(async () => {
  const w = Services.wm.getMostRecentWindow('navigator:browser');
  if (!w) throw Error('No browser window');
  const response = await w.fetch('https://raw.githubusercontent.com/Dragon74X/Zen-Personal-Mods/6ff6ff0c8fd6249c96c579ea41581885d42cf699/tools/native-blur-probe.js',
    { signal: w.AbortSignal.timeout(15000) });
  if (!response.ok) throw Error('Probe download: HTTP ' + response.status);
  const code = await response.text();
  const file = Services.dirsvc.get('TmpD', Ci.nsIFile);
  file.append('zen-native-blur-probe.js');
  file.createUnique(Ci.nsIFile.NORMAL_FILE_TYPE, 0o600);
  try {
    await IOUtils.writeUTF8(file.path, code);
    w.__zzNativeBlurFollowUpOnly = true;
    return await Services.scriptloader.loadSubScriptWithOptions(
      Services.io.newFileURI(file).spec,
      { target: w, ignoreCache: true, wantReturnValue: true, allowUnsafeURL: true }
    );
  } finally {
    delete w.__zzNativeBlurFollowUpOnly;
    await IOUtils.remove(file.path);
  }
})().catch(error => {
  const text = JSON.stringify({ probe: 'native-blur-loader', errors: [String(error)] }, null, 2);
  console.error(text);
  Cc['@mozilla.org/widget/clipboardhelper;1'].getService(Ci.nsIClipboardHelper).copyString(text);
});
