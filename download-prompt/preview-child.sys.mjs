function next(source, event) {
  return new Promise((resolve, reject) => {
    source.addEventListener(event, resolve, { once: true });
    source.addEventListener("error", reject, { once: true });
  });
}

export class ZzDownloadPreviewChild extends JSWindowActorChild {
  async receiveMessage({ data: { blob, width, height } }) {
    const win = this.contentWindow;
    const url = win.URL.createObjectURL(blob);
    const video = blob.type.startsWith("video/");
    const source = win.document.createElement(video ? "video" : "img");
    try {
      if (video) {
        source.muted = true;
        source.preload = "auto";
        const loaded = next(source, "loadeddata");
        source.src = url;
        await loaded;
        if (source.duration > 0 && Number.isFinite(source.duration)) {
          const sought = next(source, "seeked");
          source.currentTime = Math.min(source.duration / 10, 10);
          await sought;
        }
      } else {
        const loaded = next(source, "load");
        source.src = url;
        await loaded;
      }
      const w = video ? source.videoWidth : source.naturalWidth || width;
      const h = video ? source.videoHeight : source.naturalHeight || height;
      const scale = Math.min(1, width / w, height / h);
      const canvas = win.document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(w * scale));
      canvas.height = Math.max(1, Math.round(h * scale));
      const context = canvas.getContext("2d");
      if (video || blob.type === "image/svg+xml") context.drawImage(source, 0, 0, canvas.width, canvas.height);
      else {
        const decoder = new win.ImageDecoder({ data: blob.stream(), type: blob.type, desiredWidth: canvas.width, desiredHeight: canvas.height });
        try {
          const { image } = await decoder.decode();
          context.drawImage(image, 0, 0, canvas.width, canvas.height);
          image.close();
        } finally {
          decoder.close();
        }
      }
      return { natural: blob.type === "image/svg+xml" ? null : [w, h], width: canvas.width, height: canvas.height, pixels: context.getImageData(0, 0, canvas.width, canvas.height).data };
    } catch {
      return null;
    } finally {
      if (video) {
        source.removeAttribute("src");
        source.load();
      }
      win.URL.revokeObjectURL(url);
    }
  }
}
