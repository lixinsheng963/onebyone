Component({
  data: { menuId: '', playingId: '' },
  properties: {
    comment: { type: Object, value: {} }
  },
  lifetimes: {
    detached() {
      this.stopAudio();
    }
  },
  pageLifetimes: {
    hide() {
      this.stopAudio();
    }
  },
  methods: {
    onPlayVoice(e) {
      const id = e.currentTarget.dataset.id;
      const url = e.currentTarget.dataset.url;
      if (!url) return;
      if (this.data.playingId === id) {
        this.stopAudio();
        return;
      }
      this.stopAudio();
      const ctx = wx.createInnerAudioContext();
      this._audio = ctx;
      ctx.obeyMuteSwitch = false;
      ctx.src = url;
      this.setData({ playingId: id });
      ctx.onEnded(() => {
        if (this._audio !== ctx) return;
        this._audio = null;
        this.setData({ playingId: '' });
        try { ctx.destroy(); } catch (error) {}
      });
      ctx.onError(() => {
        if (this._audio !== ctx) return;
        this._audio = null;
        this.setData({ playingId: '' });
        try { ctx.destroy(); } catch (error) {}
        wx.showToast({ title: '语音播放失败，请重试', icon: 'none' });
      });
      ctx.play();
    },
    stopAudio() {
      if (this._audio) {
        const ctx = this._audio;
        this._audio = null;
        try { ctx.stop(); ctx.destroy(); } catch (error) {}
      }
      if (this.data.playingId) this.setData({ playingId: '' });
    },
    onReply(e) {
      const replyId = e.currentTarget.dataset.replyId;
      const replies = this.data.comment.replies || [];
      const target = (replyId && replies.find((item) => item.id === replyId)) || this.data.comment;
      this.triggerEvent('reply', {
        rootId: this.data.comment.id,
        comment: target
      });
    },
    onMenu(e) {
      const id = e.currentTarget.dataset.id;
      this.setData({ menuId: this.data.menuId === id ? '' : id });
    },
    onReport(e) {
      const id = e.currentTarget.dataset.id;
      const kind = e.currentTarget.dataset.kind;
      const replies = this.data.comment.replies || [];
      const target = kind === 'reply' && id ? replies.find((item) => item.id === id) : this.data.comment;
      this.setData({ menuId: '' });
      this.triggerEvent('report', { comment: target || this.data.comment });
    }
  }
});
