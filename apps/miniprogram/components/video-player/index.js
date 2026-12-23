function formatTime(value) {
  const total = Math.max(0, Math.floor(Number(value) || 0));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

Component({
  properties: {
    src: { type: String, value: '' },
    fullscreen: { type: Boolean, value: false },
    compact: { type: Boolean, value: false }
  },

  data: {
    videoId: '',
    playing: false,
    current: 0,
    duration: 0,
    currentText: '00:00',
    durationText: '00:00',
    progress: 0
  },

  lifetimes: {
    attached() {
      const id = `vp-${Date.now().toString(36)}-${Math.floor(Math.random() * 100000)}`;
      this.setData({ videoId: id });
    },
    ready() {
      this._ctx = wx.createVideoContext(this.data.videoId, this);
      this.measureProgress();
      if (this.data.fullscreen) {
        setTimeout(() => {
          if (this._ctx) this._ctx.play();
        }, 220);
      }
    },
    detached() {
      this._ctx = null;
      this._seekRect = null;
      this._seeking = false;
    }
  },

  pageLifetimes: {
    hide() {
      this.pause();
    }
  },

  methods: {
    noop() {},

    onPlay() {
      this.setData({ playing: true });
    },

    onPause() {
      if (this.data.playing) this.setData({ playing: false });
    },

    onEnded() {
      this.setData({
        playing: false,
        current: 0,
        progress: 0,
        currentText: '00:00'
      });
    },

    onTimeUpdate(event) {
      if (this._seeking) return;
      const current = Number(event.detail.currentTime) || 0;
      const duration = Number(event.detail.duration) || this.data.duration || 0;
      const progress = duration > 0 ? Math.min(100, Math.max(0, (current / duration) * 100)) : 0;
      this.setData({
        current,
        duration,
        durationText: formatTime(duration),
        currentText: formatTime(current),
        progress
      });
    },

    onLoadedMetadata(event) {
      const duration = Number(event.detail.duration) || 0;
      if (duration > 0) {
        this.setData({
          duration,
          durationText: formatTime(duration)
        });
      }
    },

    onVideoError() {
      this.setData({ playing: false });
    },

    pause() {
      if (this._ctx) this._ctx.pause();
    },

    onToggle() {
      if (!this._ctx) return;
      if (this.data.playing) {
        this._ctx.pause();
        return;
      }
      const duration = this.data.duration || 0;
      if (duration > 0 && this.data.current >= duration - 0.15) {
        this._ctx.seek(0);
      }
      this._ctx.play();
    },

    touchX(event) {
      const list = (event.touches && event.touches.length && event.touches) ||
        (event.changedTouches && event.changedTouches.length && event.changedTouches) || [];
      const touch = list[0] || {};
      if (typeof touch.clientX === 'number') return touch.clientX;
      if (typeof touch.pageX === 'number') return touch.pageX;
      return null;
    },

    measureProgress(callback) {
      wx.createSelectorQuery()
        .in(this)
        .select('.vp-progress')
        .boundingClientRect((rect) => {
          if (rect && rect.width > 0) {
            this._seekRect = { left: rect.left, width: rect.width };
          }
          if (typeof callback === 'function') callback();
        })
        .exec();
    },

    ratioForX(x) {
      const rect = this._seekRect;
      if (!rect || !rect.width || x == null) return null;
      return Math.min(1, Math.max(0, (x - rect.left) / rect.width));
    },

    previewSeek(ratio) {
      const duration = this.data.duration || 0;
      const current = duration > 0 ? duration * ratio : 0;
      this.setData({
        current,
        currentText: formatTime(current),
        progress: ratio * 100
      });
    },

    onSeekStart(event) {
      this._seeking = true;
      this._seekX = this.touchX(event);
      this._seekRect = null;
      this.measureProgress(() => {
        if (!this._seeking) return;
        const ratio = this.ratioForX(this._seekX);
        if (ratio != null) this.previewSeek(ratio);
      });
    },

    onSeekMove(event) {
      this._seekX = this.touchX(event);
      if (this._seekRect) {
        const ratio = this.ratioForX(this._seekX);
        if (ratio != null) this.previewSeek(ratio);
      }
    },

    onSeekEnd(event) {
      this._seeking = false;
      const touchX = this.touchX(event);
      if (touchX != null) this._seekX = touchX;

      const finish = () => {
        const ratio = this.ratioForX(this._seekX);
        if (ratio == null || !this._ctx) return;
        const duration = this.data.duration || 0;
        if (duration <= 0) return;
        const target = Math.min(duration, Math.max(0, duration * ratio));
        this._ctx.seek(target);
        this.setData({
          current: target,
          currentText: formatTime(target),
          progress: ratio * 100
        });
      };

      if (!this._seekRect) {
        this.measureProgress(finish);
      } else {
        finish();
      }
    },

    onFullscreen() {
      if (this.data.fullscreen || !this.data.src) return;
      const url = `/pages/video/index?src=${encodeURIComponent(this.data.src)}`;
      this.pause();
      wx.navigateTo({ url });
    },

    onExit() {
      this.pause();
      wx.navigateBack({ delta: 1 });
    }
  }
});
