import videojs from "video.js";
import type VideoJsPlayer from "video.js/dist/types/player";
import type MenuButton from "video.js/dist/types/menu/menu-button";
import type MenuItem from "video.js/dist/types/menu/menu-item";
import type Plugin from "video.js/dist/types/plugin";
import type HtmlTrackElement from "video.js/dist/types/tracks/html-track-element";

export interface ISource {
  src: string;
  type?: string;
  label?: string;
  errored?: boolean;
}

// invalid source, loaded when a scene has no sources
const EMPTY_SRC = "data:,";

class SourceMenuItem extends (videojs.getComponent(
  "MenuItem"
) as typeof MenuItem) {
  public source: ISource;
  public isSelected = false;

  constructor(parent: SourceMenuButton, source: ISource) {
    const options = {
      selectable: true,
      multiSelectable: false,
      label: source.label || source.type,
    };

    super(parent.player(), options);

    this.source = source;

    this.addClass("vjs-source-menu-item");
  }

  selected(selected: boolean): void {
    super.selected(selected);
    this.isSelected = selected;
  }

  handleClick() {
    if (this.isSelected) return;

    this.trigger("selected");
  }
}

class SourceMenuButton extends (videojs.getComponent(
  "MenuButton"
) as typeof MenuButton) {
  // @ts-expect-error v8's generated types declare MenuButton.items as void
  private items: SourceMenuItem[] = [];
  private selectedSource: ISource | null = null;

  constructor(player: VideoJsPlayer) {
    super(player);

    player.on("loadstart", () => {
      this.update();
    });
  }

  public setSources(sources: ISource[]) {
    this.selectedSource = null;

    this.items = sources.map((source, i) => {
      if (i === 0) {
        this.selectedSource = source;
      }

      const item = new SourceMenuItem(this, source);

      item.on("selected", () => {
        this.selectedSource = source;

        this.trigger("sourceselected", source);
      });

      return item;
    });
  }

  createEl() {
    return videojs.dom.createEl("div", {
      className:
        "vjs-source-selector vjs-menu-button vjs-menu-button-popup vjs-control vjs-button",
    });
  }

  createItems() {
    if (this.items === undefined) return [];

    for (const item of this.items) {
      item.selected(item.source === this.selectedSource);
    }

    return this.items;
  }

  setSelectedSource(source: ISource) {
    this.selectedSource = source;
    if (this.items === undefined) return;

    for (const item of this.items) {
      item.selected(item.source === this.selectedSource);
    }
  }

  markSourceErrored(source: ISource) {
    const item = this.items.find((i) => i.source.src === source.src);
    if (item === undefined) return;

    item.addClass("vjs-source-menu-item-error");
  }
}

class SourceSelectorPlugin extends (videojs.getPlugin(
  "plugin"
) as typeof Plugin) {
  private menu: SourceMenuButton;
  private sources: ISource[] = [];
  private selectedIndex = -1;
  private cleanupTextTracks: HtmlTrackElement[] = [];
  private manualTextTracks: HtmlTrackElement[] = [];

  // don't auto play next source if user manually selected a source
  private manuallySelected = false;

  // returns whether playback is currently intended (autostart or already playing).
  // used to avoid auto-starting playback during source resolution/failover.
  private shouldAutoplay: () => boolean = () => false;

  // shown when no source is playable. If unset, the default error is used.
  private unsupportedMessage?: string;

  constructor(player: VideoJsPlayer) {
    super(player);

    this.menu = new SourceMenuButton(player);

    this.menu.on("sourceselected", (_: Event, source: ISource) => {
      this.selectedIndex = this.sources.indexOf(source);
      if (this.selectedIndex === -1) return;

      this.manuallySelected = true;

      const loadSrc = this.sources[this.selectedIndex];

      const currentTime = player.currentTime();
      const paused = player.paused();

      player.src(loadSrc);
      player.one("canplay", () => {
        if (paused) {
          player.pause();
        }
        player.currentTime(currentTime);
      });
      player.play();
    });

    player.on("ready", () => {
      const { controlBar } = player;
      const fullscreenToggle = controlBar.getChild("fullscreenToggle")!.el();
      controlBar.addChild(this.menu);
      controlBar.el().insertBefore(this.menu.el(), fullscreenToggle);
    });

    // every load clears the error, so raise it again each time
    player.on("loadstart", () => {
      if (player.currentSrc() === EMPTY_SRC) {
        player.error(MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED);
      }
    });

    player.on("loadedmetadata", () => {
      if (!player.videoWidth() && !player.videoHeight()) {
        // Occurs during preload when videos with supported audio/unsupported video are preloaded.
        // Treat this as a decoding error and try the next source without playing.
        // However on Safari we get an media event when m3u8 or mpd is loaded which needs to be ignored.
        if (player.error() !== null) return;

        const currentSrc = player.currentSrc();
        if (currentSrc === null) return;

        if (currentSrc.includes(".m3u8") || currentSrc.includes(".mpd")) {
          if (this.shouldAutoplay()) {
            player.play();
          }
        } else {
          player.error(MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED);
          return;
        }
      }
    });

    player.on("error", () => {
      const error = player.error();
      if (!error) return;

      // Only try next source if media was unsupported
      if (
        error.code !== MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED &&
        error.code !== MediaError.MEDIA_ERR_DECODE
      )
        return;

      const currentSource = player.currentSource() as ISource;
      console.log(`Source '${currentSource.label}' is unsupported`);

      // mark current source as errored
      currentSource.errored = true;
      this.menu.markSourceErrored(currentSource);

      if (
        this.unsupportedMessage &&
        this.selectedIndex + 1 >= this.sources.length
      ) {
        this.showUnsupportedMessage(this.unsupportedMessage);
        return;
      }

      // don't auto play next source if user manually selected a source
      if (this.manuallySelected) {
        return;
      }

      // TODO - make auto play next source configurable
      // try the next source in the list
      if (
        this.selectedIndex !== -1 &&
        this.selectedIndex + 1 < this.sources.length
      ) {
        this.selectedIndex += 1;
        const newSource = this.sources[this.selectedIndex];
        console.log(`Trying next source in playlist: '${newSource.label}'`);
        this.menu.setSelectedSource(newSource);

        const currentTime = player.currentTime();
        player.src(newSource);
        player.load();
        player.one("canplay", () => {
          player.currentTime(currentTime);
        });
        if (this.shouldAutoplay()) {
          player.play();
        }
      } else {
        console.log("No more sources in playlist");
      }
    });
  }

  private async showUnsupportedMessage(message: string) {
    const { player } = this;
    const error = player.error();
    const source = this.sources[this.selectedIndex];

    if (source) {
      // browsers also report failed requests as unsupported sources, so check
      // that the file is reachable before blaming its format. Always request the
      // direct stream, since converted streams start ffmpeg and return an empty
      // response if the file is missing.
      const url = new URL(source.src);
      url.pathname = url.pathname.replace(/\/stream\.\w+$/, "/stream");
      try {
        const response = await fetch(url, {
          headers: { Range: "bytes=0-0" },
        });
        await response.body?.cancel();
        if (!response.ok) return;
      } catch {
        return;
      }

      // ignore if the source or error has changed in the meantime
      if (player.isDisposed() || player.error() !== error) return;
    }

    // audio may still be playing if only the video format is unsupported
    player.pause();
    player.error(message);
  }

  setUnsupportedMessage(message?: string) {
    this.unsupportedMessage = message;
  }

  setSources(sources: ISource[]) {
    const cleanupTracks = this.cleanupTextTracks.splice(0);
    for (const track of cleanupTracks) {
      this.player.removeRemoteTextTrack(track);
    }

    this.menu.setSources(sources);
    if (sources.length !== 0) {
      this.selectedIndex = 0;
    } else {
      this.selectedIndex = -1;
    }

    this.sources = sources;

    if (sources.length === 0) {
      // src(undefined) would keep the previous source
      this.player.src({ src: EMPTY_SRC, type: "video/mp4" });
      return;
    }

    this.player.src(sources[0]);
  }

  setShouldAutoplay(fn: () => boolean) {
    this.shouldAutoplay = fn;
  }

  get textTracks(): HtmlTrackElement[] {
    return [...this.cleanupTextTracks, ...this.manualTextTracks];
  }

  addTextTrack(
    options: Parameters<VideoJsPlayer["addRemoteTextTrack"]>[0],
    manualCleanup: boolean
  ) {
    const track = this.player.addRemoteTextTrack(options, true);
    if (manualCleanup) {
      this.manualTextTracks.push(track);
    } else {
      this.cleanupTextTracks.push(track);
    }
    return track;
  }

  removeTextTrack(track: HtmlTrackElement) {
    this.player.removeRemoteTextTrack(track);
    let index = this.manualTextTracks.indexOf(track);
    if (index !== -1) {
      this.manualTextTracks.splice(index, 1);
    }
    index = this.cleanupTextTracks.indexOf(track);
    if (index !== -1) {
      this.cleanupTextTracks.splice(index, 1);
    }
  }
}

// Register the plugin with video.js.
videojs.registerComponent("SourceMenuButton", SourceMenuButton);
videojs.registerPlugin("sourceSelector", SourceSelectorPlugin);

declare module "video.js/dist/types/player" {
  export default interface Player {
    sourceSelector: () => SourceSelectorPlugin;
  }
}

export default SourceSelectorPlugin;
