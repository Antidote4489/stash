import React, { useEffect, useRef, useState, useCallback } from "react";
import { flushSync } from "react-dom";
import useResizeObserver from "@react-hook/resize-observer";
import * as GQL from "src/core/generated-graphql";

const ZOOM_STEP = 1.1;
const ZOOM_FACTOR = 700;
const SCROLL_GROUP_THRESHOLD = 8;
const SCROLL_GROUP_EXIT_THRESHOLD = 4;
const SCROLL_INFINITE_THRESHOLD = 10;
const SCROLL_PAN_STEP = 75;
const SCROLL_PAN_FACTOR = 2;
// zoom levels reached by clicking, relative to the default zoom
const CLICK_ZOOM_LEVEL_1 = 3;
const CLICK_ZOOM_LEVEL_2 = 6;
const CLICK_ZOOM_EPSILON = 0.001;
// touchpad pinches are received as wheel events with ctrlKey set
const PINCH_WHEEL_FACTOR = 100;
const PINCH_WHEEL_MAX_DELTA = 25;
const WHEEL_LINE_HEIGHT = 16;
// fraction of the viewport that may be left empty when moving the image
const MAX_EMPTY_FRACTION = 1 / 3;
// pointer movement (in px) beyond which a press is a drag and not a click
const DRAG_THRESHOLD = 5;
const SWIPE_THRESHOLD = 50;
const DOUBLE_TAP_TIMEOUT = 300;
const DOUBLE_TAP_DISTANCE = 30;
// vertical distance (in px) that changes the zoom by a factor of e
const QUICK_ZOOM_FACTOR = 150;
const CLASSNAME = "Lightbox";
const CLASSNAME_GRABBING = `${CLASSNAME}-grabbing`;
const CLASSNAME_NAVZONE = `${CLASSNAME}-navzone`;
const CLASSNAME_CAROUSEL = `${CLASSNAME}-carousel`;
const CLASSNAME_IMAGE = `${CLASSNAME_CAROUSEL}-image`;

function calculateDefaultZoom(
  width: number,
  height: number,
  boundWidth: number,
  boundHeight: number,
  displayMode: GQL.ImageLightboxDisplayMode,
  scaleUp: boolean
) {
  // set initial zoom level based on options
  let xZoom: number;
  let yZoom: number;
  let newZoom = 1;
  switch (displayMode) {
    case GQL.ImageLightboxDisplayMode.FitXy:
      xZoom = boundWidth / width;
      yZoom = boundHeight / height;

      if (!scaleUp) {
        xZoom = Math.min(xZoom, 1);
        yZoom = Math.min(yZoom, 1);
      }
      newZoom = Math.min(xZoom, yZoom);
      break;
    case GQL.ImageLightboxDisplayMode.FitX:
      newZoom = boundWidth / width;

      if (!scaleUp) {
        newZoom = Math.min(newZoom, 1);
      }
      break;
    case GQL.ImageLightboxDisplayMode.Original:
      newZoom = 1;
      break;
  }

  return newZoom;
}

// Returns the positions at which the edges of the scaled image touch the edges
// of the box. Both are the centered position if the scaled image fits the box.
function getRange(imageSize: number, boxSize: number, scale: number) {
  // the untransformed image overflows the end of the box if it doesn't fit
  const center = Math.min((boxSize - imageSize) / 2, 0);
  const overflow = Math.max((scale * imageSize - boxSize) / 2, 0);
  return [center - overflow, center + overflow];
}

function clampPosition(
  position: number,
  imageSize: number,
  boxSize: number,
  scale: number
) {
  const [min, max] = getRange(imageSize, boxSize, scale);
  // max - min is 0 if the image fits, so zooming out always ends up centered
  const slack = Math.min(boxSize * MAX_EMPTY_FRACTION, max - min);
  return Math.min(Math.max(position, min - slack), max + slack);
}

function getClickZoom(zoom: number) {
  if (zoom <= 1 + CLICK_ZOOM_EPSILON) return CLICK_ZOOM_LEVEL_1;
  if (zoom <= CLICK_ZOOM_LEVEL_1 + CLICK_ZOOM_EPSILON) return 1;
  return CLICK_ZOOM_LEVEL_1;
}

function getDoubleClickZoom(zoom: number) {
  return zoom >= CLICK_ZOOM_LEVEL_2 - CLICK_ZOOM_EPSILON
    ? 1
    : CLICK_ZOOM_LEVEL_2;
}

interface IPoint {
  x: number;
  y: number;
}

interface IView {
  position: IPoint;
  zoom: number;
  // center of the image on the screen
  center: IPoint;
}

// State at the start of a drag/pinch. Movement is always calculated relative to
// this, and it is replaced whenever a finger is added or removed.
interface IGesture extends IView {
  mid: IPoint;
  distance: number;
}

interface IProps {
  src: string;
  width: number;
  height: number;
  displayMode: GQL.ImageLightboxDisplayMode;
  scaleUp: boolean;
  scrollMode: GQL.ImageLightboxScrollMode;
  resetPosition?: boolean;
  zoom: number;
  scrollAttemptsBeforeChange: number;
  // these refs must be outside of LightboxImage,
  // since they need to be shared between all LightboxImages
  firstScroll: React.MutableRefObject<number | null>;
  inScrollGroup: React.MutableRefObject<boolean>;
  current: boolean;
  allowNavigation: boolean;
  // set to true to align image with bottom instead of top
  alignBottom?: boolean;
  // returns the zoom that was actually applied
  setZoom: (v: number) => number;
  debouncedScrollReset: () => void;
  onLeft: () => void;
  onRight: () => void;
  isVideo: boolean;
}

export const LightboxImage: React.FC<IProps> = ({
  src,
  width,
  height,
  displayMode,
  scaleUp,
  scrollMode,
  resetPosition,
  zoom,
  scrollAttemptsBeforeChange,
  firstScroll,
  inScrollGroup,
  current,
  allowNavigation,
  alignBottom,
  setZoom,
  debouncedScrollReset,
  onLeft,
  onRight,
  isVideo,
}) => {
  const [defaultZoom, setDefaultZoom] = useState(1);
  const [unclampedX, setPositionX] = useState(0);
  const [unclampedY, setPositionY] = useState(0);
  const [imageWidth, setImageWidth] = useState(width);
  const [imageHeight, setImageHeight] = useState(height);
  const [boxWidth, setBoxWidth] = useState(0);
  const [boxHeight, setBoxHeight] = useState(0);
  const dimensionsProvided = width > 0 && height > 0;

  // clamp here so that it applies regardless of what changed position or zoom
  const scale = defaultZoom * zoom;
  const positionX = clampPosition(unclampedX, imageWidth, boxWidth, scale);
  const positionY = clampPosition(unclampedY, imageHeight, boxHeight, scale);
  // allow for rounding errors
  const isWiderThanBox = scale * imageWidth > boxWidth + 0.5;

  const resetPositionRef = useRef(resetPosition);

  const container = useRef<HTMLDivElement>(null);
  const wrapper = useRef<HTMLDivElement>(null);
  const pointers = useRef(new Map<number, IPoint>());
  const gesture = useRef<IGesture>();
  const pointerType = useRef("mouse");
  // what the current (or last) press turned into
  const action = useRef<"press" | "drag" | "quickZoom" | "multiTouch">("press");
  // the view before the last single click, for when it becomes a double click
  const beforeClick = useRef<IView>();
  const lastTap = useRef({ time: Number.NEGATIVE_INFINITY, x: 0, y: 0 });
  // whether the current press may complete a double click/tap
  const isSecondPress = useRef(false);
  const onPinchWheel = useRef<(ev: WheelEvent) => void>();

  const scrollAttempts = useRef(0);

  const measureBox = useCallback(() => {
    const box = container.current;
    if (box) {
      setBoxWidth(box.offsetWidth);
      setBoxHeight(box.offsetHeight);
    }
  }, []);

  useEffect(measureBox, [measureBox]);
  useResizeObserver(container, measureBox);

  useEffect(() => {
    const el = container.current!;

    function onWheel(ev: WheelEvent) {
      if (!ev.ctrlKey) return;
      // React's wheel listeners are passive, so can't stop the browser from
      // zooming the page
      ev.preventDefault();
      ev.stopPropagation();
      onPinchWheel.current?.(ev);
    }

    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  useEffect(() => {
    const lightbox = container.current!.closest(`.${CLASSNAME}`);
    return () => lightbox?.classList.remove(CLASSNAME_GRABBING);
  }, []);

  useEffect(() => {
    if (!current) beforeClick.current = undefined;
  }, [current]);

  useEffect(() => {
    const video = container.current?.querySelector("video");
    if (!video) return;

    if (current) {
      // rejects if navigated away before playback starts
      video.play().catch(() => {});
    } else {
      video.pause();
    }
  }, [current]);

  useEffect(() => {
    if (dimensionsProvided) {
      return;
    }
    let mounted = true;
    const img = new Image();
    function onLoad() {
      if (mounted) {
        setImageWidth(img.width);
        setImageHeight(img.height);
      }
    }

    img.onload = onLoad;
    img.src = src;

    return () => {
      mounted = false;
    };
  }, [src, dimensionsProvided]);

  const calculateInitialPosition = useCallback(
    (appliedZoom: number) => {
      // Center image from container's center
      const newPositionX = Math.min((boxWidth - imageWidth) / 2, 0);
      let newPositionY: number;

      if (displayMode === GQL.ImageLightboxDisplayMode.FitXy) {
        newPositionY = Math.min((boxHeight - imageHeight) / 2, 0);
      } else {
        // otherwise, align image with container
        const [minY, maxY] = getRange(imageHeight, boxHeight, appliedZoom);
        if (!alignBottom) {
          newPositionY = maxY;
        } else {
          newPositionY = minY;
        }
      }

      return [newPositionX, newPositionY];
    },
    [displayMode, boxWidth, imageWidth, boxHeight, imageHeight, alignBottom]
  );

  useEffect(() => {
    // don't set anything until we have the dimensions
    if (!imageWidth || !imageHeight || !boxWidth || !boxHeight) {
      return;
    }

    if (!scaleUp && imageWidth < boxWidth && imageHeight < boxHeight) {
      setDefaultZoom(1);
      setPositionX(0);
      setPositionY(0);
      return;
    }

    // set initial zoom level based on options
    const newZoom = calculateDefaultZoom(
      imageWidth,
      imageHeight,
      boxWidth,
      boxHeight,
      displayMode,
      scaleUp
    );

    setDefaultZoom(newZoom);

    const [newPositionX, newPositionY] = calculateInitialPosition(newZoom * 1);

    setPositionX(newPositionX);
    setPositionY(newPositionY);

    if (alignBottom) {
      scrollAttempts.current = scrollAttemptsBeforeChange;
    } else {
      scrollAttempts.current = -scrollAttemptsBeforeChange;
    }
  }, [
    imageWidth,
    imageHeight,
    boxWidth,
    boxHeight,
    displayMode,
    scaleUp,
    alignBottom,
    calculateInitialPosition,
    scrollAttemptsBeforeChange,
  ]);

  useEffect(() => {
    if (resetPosition !== resetPositionRef.current) {
      resetPositionRef.current = resetPosition;

      const [x, y] = calculateInitialPosition(zoom * defaultZoom);
      setPositionX(x);
      setPositionY(y);
    }
  }, [zoom, defaultZoom, resetPosition, calculateInitialPosition]);

  function getScrollMode(ev: React.WheelEvent) {
    if (ev.shiftKey) {
      switch (scrollMode) {
        case GQL.ImageLightboxScrollMode.Zoom:
          return GQL.ImageLightboxScrollMode.PanY;
        case GQL.ImageLightboxScrollMode.PanY:
          return GQL.ImageLightboxScrollMode.Zoom;
      }
    }

    return scrollMode;
  }

  function onContainerScroll(ev: React.WheelEvent) {
    // don't zoom if mouse isn't over image
    if (getScrollMode(ev) === GQL.ImageLightboxScrollMode.PanY) {
      onImageScroll(ev);
    }
  }

  function onLeftScroll(
    ev: React.WheelEvent,
    scrollable: boolean,
    infinite: boolean
  ) {
    if (infinite) {
      // for infinite scrolls, only change once per scroll "group"
      if (ev.deltaY <= -SCROLL_GROUP_THRESHOLD) {
        if (!inScrollGroup.current) {
          onLeft();
        }
      }
    } else {
      // #2535 - require additional scrolls before changing page
      if (
        !scrollable ||
        scrollAttempts.current <= -scrollAttemptsBeforeChange
      ) {
        scrollAttempts.current = 0;
        onLeft();
      } else {
        scrollAttempts.current--;
      }
    }
  }

  function onRightScroll(
    ev: React.WheelEvent,
    scrollable: boolean,
    infinite: boolean
  ) {
    if (infinite) {
      // for infinite scrolls, only change once per scroll "group"
      if (ev.deltaY >= SCROLL_GROUP_THRESHOLD) {
        if (!inScrollGroup.current) {
          onRight();
        }
      }
    } else {
      // #2535 - require additional scrolls before changing page
      if (!scrollable || scrollAttempts.current >= scrollAttemptsBeforeChange) {
        scrollAttempts.current = 0;
        onRight();
      } else {
        scrollAttempts.current++;
      }
    }
  }

  function onImageScrollPanY(ev: React.WheelEvent, infinite: boolean) {
    if (!current) return;

    const [minY, maxY] = getRange(imageHeight, boxHeight, scale);

    const scrollable = minY !== maxY;

    let newPositionY: number;
    if (infinite) {
      newPositionY = positionY - ev.deltaY / SCROLL_PAN_FACTOR;
    } else {
      newPositionY =
        positionY + (ev.deltaY < 0 ? SCROLL_PAN_STEP : -SCROLL_PAN_STEP);
    }

    // #2389 - if scroll up and at top, then go to previous image
    // if scroll down and at bottom, then go to next image
    // the image may have been dragged beyond either end
    if (newPositionY > positionY && positionY >= maxY) {
      onLeftScroll(ev, scrollable, infinite);
    } else if (newPositionY < positionY && positionY <= minY) {
      onRightScroll(ev, scrollable, infinite);
    } else {
      scrollAttempts.current = 0;

      // ensure image doesn't go offscreen
      newPositionY = Math.max(newPositionY, Math.min(minY, positionY));
      newPositionY = Math.min(newPositionY, Math.max(maxY, positionY));

      setPositionY(newPositionY);
    }

    ev.stopPropagation();
  }

  function onImageScroll(ev: React.WheelEvent) {
    // the drag determines the position
    if (pointers.current.size) return;
    beforeClick.current = undefined;

    const absDeltaY = Math.abs(ev.deltaY);
    const firstDeltaY = firstScroll.current;
    // detect infinite scrolling (mousepad, mouse with infinite scrollwheel)
    const infinite =
      // scrolling is infinite if deltaY is small
      absDeltaY < SCROLL_INFINITE_THRESHOLD ||
      // or if scroll events come quickly and the first one was small
      (firstDeltaY !== null &&
        Math.abs(firstDeltaY) < SCROLL_INFINITE_THRESHOLD);

    switch (getScrollMode(ev)) {
      case GQL.ImageLightboxScrollMode.Zoom: {
        let percent: number;
        if (infinite) {
          percent = 1 - ev.deltaY / ZOOM_FACTOR;
        } else {
          percent = ev.deltaY < 0 ? ZOOM_STEP : 1 / ZOOM_STEP;
        }
        zoomAt({ x: ev.clientX, y: ev.clientY }, zoom * percent);
        break;
      }
      case GQL.ImageLightboxScrollMode.PanY:
        onImageScrollPanY(ev, infinite);
        break;
    }
    if (firstDeltaY === null) {
      firstScroll.current = ev.deltaY;
    }
    if (absDeltaY >= SCROLL_GROUP_THRESHOLD) {
      inScrollGroup.current = true;
    } else if (absDeltaY <= SCROLL_GROUP_EXIT_THRESHOLD) {
      // only "exit" the scroll group if speed has slowed considerably
      inScrollGroup.current = false;
    }
    debouncedScrollReset();
  }

  function getCenter(): IPoint {
    const rect = wrapper.current!.getBoundingClientRect();
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  }

  function getView(): IView {
    return {
      position: { x: positionX, y: positionY },
      zoom,
      center: getCenter(),
    };
  }

  function getPointers() {
    const [a, b] = [...pointers.current.values()];
    if (!b) return { mid: a, distance: 0 };
    return {
      mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
      distance: Math.hypot(a.x - b.x, a.y - b.y),
    };
  }

  function startGesture() {
    gesture.current = pointers.current.size
      ? { ...getView(), ...getPointers() }
      : undefined;
  }

  // zooms and moves so that the image point at start.mid ends up at mid
  function transformFrom(
    start: IView & { mid: IPoint },
    mid: IPoint,
    newZoom: number
  ) {
    // render immediately - events may arrive faster than React would render, and
    // each one needs to start from the result of the last
    flushSync(() => {
      const ratio = setZoom(newZoom) / start.zoom;
      setPositionX(
        start.position.x +
          (mid.x - start.mid.x) +
          (start.mid.x - start.center.x) * (1 - ratio)
      );
      setPositionY(
        start.position.y +
          (mid.y - start.mid.y) +
          (start.mid.y - start.center.y) * (1 - ratio)
      );
    });
  }

  function zoomAt(mid: IPoint, newZoom: number, from = getView()) {
    transformFrom({ ...from, mid }, mid, newZoom);
  }

  onPinchWheel.current = (ev) => {
    if (!current || pointers.current.size) return;
    beforeClick.current = undefined;

    let delta = ev.deltaY;
    if (ev.deltaMode === WheelEvent.DOM_DELTA_LINE) delta *= WHEEL_LINE_HEIGHT;
    else if (ev.deltaMode === WheelEvent.DOM_DELTA_PAGE) delta *= boxHeight;
    delta = Math.max(-PINCH_WHEEL_MAX_DELTA, delta);
    delta = Math.min(PINCH_WHEEL_MAX_DELTA, delta);

    zoomAt(
      { x: ev.clientX, y: ev.clientY },
      zoom * Math.exp(-delta / PINCH_WHEEL_FACTOR)
    );
  };

  function setGrabbing(grabbing: boolean) {
    // set on the whole lightbox, since the pointer may leave the image
    container.current
      ?.closest(`.${CLASSNAME}`)
      ?.classList.toggle(CLASSNAME_GRABBING, grabbing);
  }

  function onPointerDown(ev: React.PointerEvent) {
    if (ev.button !== 0 || !current) return;

    pointerType.current = ev.pointerType;
    if (pointers.current.size === 0) {
      action.current = "press";
      const { time, x, y } = lastTap.current;
      // for the mouse, this is set by onMouseDown
      isSecondPress.current =
        ev.pointerType !== "mouse" &&
        ev.timeStamp - time < DOUBLE_TAP_TIMEOUT &&
        Math.hypot(ev.clientX - x, ev.clientY - y) < DOUBLE_TAP_DISTANCE;
      lastTap.current.time = Number.NEGATIVE_INFINITY;
    } else {
      action.current = "multiTouch";
    }

    // capture on the target so that the resulting click keeps its target
    (ev.target as Element).setPointerCapture(ev.pointerId);
    pointers.current.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    startGesture();
  }

  function onMouseDown(ev: React.MouseEvent) {
    // touch emulates mouse events
    if (pointerType.current === "mouse") {
      isSecondPress.current = ev.detail % 2 === 0;
    }
  }

  function onPointerMove(ev: React.PointerEvent) {
    let start = gesture.current;
    if (!start || !current || !pointers.current.has(ev.pointerId)) return;

    pointers.current.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });

    const { mid, distance } = getPointers();
    if (
      action.current === "press" &&
      Math.hypot(mid.x - start.mid.x, mid.y - start.mid.y) > DRAG_THRESHOLD
    ) {
      const isMouse = ev.pointerType === "mouse";
      action.current = isSecondPress.current && !isMouse ? "quickZoom" : "drag";
      if (isMouse) setGrabbing(true);

      // double click and hold: the first click has already changed the zoom. Undo
      // that if the image was zoomed in, so that the drag moves what was visible.
      const before = beforeClick.current;
      if (isSecondPress.current && before && before.zoom > 1) {
        start = { ...start, ...before };
        gesture.current = start;
      }
      beforeClick.current = undefined;
    }

    if (action.current === "quickZoom") {
      const factor = Math.exp((mid.y - start.mid.y) / QUICK_ZOOM_FACTOR);
      transformFrom(start, start.mid, start.zoom * factor);
      return;
    }

    transformFrom(
      start,
      mid,
      start.distance ? (start.zoom * distance) / start.distance : start.zoom
    );
  }

  function onPointerEnd(ev: React.PointerEvent) {
    const start = gesture.current;
    if (!pointers.current.delete(ev.pointerId)) return;
    // restart from the remaining finger, so that the image doesn't jump
    startGesture();
    if (pointers.current.size) return;

    setGrabbing(false);
    if (start && ev.type === "pointerup" && ev.pointerType !== "mouse") {
      onTouchEnd(ev, start);
    }
  }

  function onTouchEnd(ev: React.PointerEvent, start: IGesture) {
    const point = { x: ev.clientX, y: ev.clientY };

    if (action.current === "press") {
      if (!wrapper.current!.contains(ev.target as Node)) return;

      if (isSecondPress.current) zoomAt(point, getDoubleClickZoom(zoom));
      else lastTap.current = { ...point, time: ev.timeStamp };
    } else if (action.current === "drag") {
      // swipe to navigate, unless the image can be moved sideways
      const canSwipe =
        current && allowNavigation && zoom === 1 && !isWiderThanBox;
      const x = point.x - start.mid.x;
      const y = point.y - start.mid.y;
      if (!canSwipe || Math.abs(x) < SWIPE_THRESHOLD) return;
      if (Math.abs(x) < 2 * Math.abs(y)) return;

      if (x < 0) onRight();
      else onLeft();
    }
  }

  function onImageClick(ev: React.MouseEvent) {
    // taps are handled by onTouchEnd
    if (action.current !== "press" || pointerType.current !== "mouse") return;

    // ignore clicks while the image moves away, and quick successive clicks that
    // started elsewhere, such as on the navigation zone of the previous image
    if (!current || (ev.detail > 1 && !beforeClick.current)) return;

    const point = { x: ev.clientX, y: ev.clientY };
    if (ev.detail % 2 === 0) {
      const before = beforeClick.current!;
      zoomAt(point, getDoubleClickZoom(before.zoom), before);
    } else {
      beforeClick.current = getView();
      zoomAt(point, getClickZoom(zoom));
    }
  }

  function onContainerClick(ev: React.MouseEvent) {
    // clicking the background closes the lightbox - dragging it shouldn't
    if (action.current !== "press") ev.stopPropagation();
  }

  function renderNavZones() {
    const gapX = (boxWidth - scale * imageWidth) / 2;
    if (!current || !allowNavigation || zoom !== 1 || gapX < 1) return;

    const gapY = Math.max((boxHeight - scale * imageHeight) / 2, 0);
    const style = { top: gapY, bottom: gapY, width: `min(6rem, ${gapX}px)` };
    const offset = `calc(100% - ${gapX}px)`;

    // not focusable, since the navigation buttons do the same
    return (
      <>
        <div
          className={CLASSNAME_NAVZONE}
          role="presentation"
          style={{ ...style, right: offset }}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => onLeft()}
        />
        <div
          className={CLASSNAME_NAVZONE}
          role="presentation"
          style={{ ...style, left: offset }}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => onRight()}
        />
      </>
    );
  }

  const ImageView = isVideo ? "video" : "img";

  return (
    <div
      ref={container}
      className={`${CLASSNAME_IMAGE}`}
      onWheel={(e) => onContainerScroll(e)}
      onClick={onContainerClick}
      onMouseDown={onMouseDown}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerEnd}
      onPointerCancel={onPointerEnd}
    >
      {defaultZoom ? (
        /* The transform is applied to this wrapper rather than the <img>
           to work around a Safari rendering bug: `transform: scale` on
           an <img> with very large intrinsic dimensions distorts the
           image's aspect ratio. See #5087. */
        <div
          ref={wrapper}
          className={`${CLASSNAME_IMAGE}-wrapper`}
          style={{
            transform: `translate(${positionX}px, ${positionY}px) scale(${scale})`,
          }}
        >
          <source srcSet={src} media="(min-width: 800px)" />
          {/* XXbiome-ignore jsx-a11y/no-noninteractive-element-interactions */}
          <ImageView
            loop={isVideo}
            src={src}
            alt=""
            draggable={false}
            style={{
              cursor: getClickZoom(zoom) > zoom ? "zoom-in" : "zoom-out",
            }}
            onWheel={current ? (e) => onImageScroll(e) : undefined}
            onClick={onImageClick}
          />
        </div>
      ) : undefined}
      {renderNavZones()}
    </div>
  );
};
