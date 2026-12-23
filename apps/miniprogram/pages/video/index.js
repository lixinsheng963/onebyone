Page({
  data: {
    src: ''
  },

  onLoad(options) {
    let src = (options && options.src) || '';
    if (src) {
      try {
        src = decodeURIComponent(src);
      } catch (error) {
        // keep the original value when decoding fails
      }
    }
    this.setData({ src });
  }
});
