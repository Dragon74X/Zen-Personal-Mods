let opening;
export function openRouterCache({ Services, IOUtils, PathUtils, JSONFile }) {
  return opening ||= (async () => {
    const path = PathUtils.join(PathUtils.profileDir, "zen-personal-mods-router-cache.json");
    const keys = ["creators", "avatars", "learned-names", "covers"];
    const record = value => value && typeof value === "object" && !Array.isArray(value) ? value : {};
    let data = {};
    if (await IOUtils.exists(path)) data = record(await IOUtils.readJSON(path));
    const migrated = new Map();
    for (const key of keys) {
      const text = Services.prefs.getStringPref("zzrouter." + key, "");
      if (text) {
        try { data[key] = { ...record(JSON.parse(text)), ...record(data[key]) }; migrated.set(key, text); }
        catch (error) { console.warn("[TabRouter] Retaining unreadable cache preference:", key, error); }
      }
    }
    if (migrated.size) {
      await IOUtils.writeJSON(path, data, { tmpPath: path + ".tmp" });
      for (const [key, text] of migrated) if (Services.prefs.getStringPref("zzrouter." + key, "") === text) Services.prefs.clearUserPref("zzrouter." + key);
    }
    const file = new JSONFile({ path, saveDelayMs: 500 });
    await file.load();
    const historyOn = () => { try { return Services.prefs.getBoolPref("places.history.enabled", true); } catch { return true; } };
    const changed = key => Services.obs.notifyObservers(null, "zzrouter-cache-changed", "zzrouter." + key);
    const within = (host, domain) => host === domain || host.endsWith("." + domain);
    const mentions = (text, domain) => {
      for (const m of String(text).matchAll(/https?:\/\/([^/?#\s"'\\:]+)/gi)) if (within(m[1].toLowerCase(), domain)) return true;
      return false;
    };
    const pageHost = key => /^\d+:([^/?#:]+)/.exec(key)?.[1] || "";
    const purge = {
      observe(_subject, topic, data) {
        if (topic === "browser:purge-session-history") {
          for (const key of keys) file.data[key] = {};
        } else if (topic === "browser:purge-session-history-for-domain" && typeof data === "string" && data) {
          const domain = data.toLowerCase().replace(/^\./, "");
          const video = ["youtube.com", "youtu.be", "ytimg.com"].some(d => within(domain, d) || within(d, domain));
          for (const key of keys) {
            const entries = record(file.data[key]);
            for (const [k, v] of Object.entries(entries)) {
              if ((key === "covers" && within(pageHost(k), domain)) || mentions(k, domain) || mentions(JSON.stringify(v ?? ""), domain) || (key === "covers" && video && v?.kind === "video")) delete entries[k];
            }
            file.data[key] = entries;
          }
        } else return;
        file.saveSoon();
        for (const key of keys) changed(key);
      },
    };
    for (const topic of ["browser:purge-session-history", "browser:purge-session-history-for-domain"]) {
      try { Services.obs.addObserver(purge, topic); } catch {}
    }
    return {
      read(key) { return structuredClone(record(file.data[key])); },
      write(key, value) {
        if (!keys.includes(key)) throw new Error("Unknown Router cache: " + key);
        if (!historyOn()) return;
        file.data[key] = value;
        file.saveSoon();
        changed(key);
      },
    };
  })().catch(error => { opening = null; throw error; });
}
