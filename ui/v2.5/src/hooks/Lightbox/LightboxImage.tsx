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
const CLICK_ZOOM = 2;
// pointer movement (in px) beyond which a press is a drag and not a click
const DRAG_THRESHOLD = 5;
const CLASSNAME = "Lightbox";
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

interface IPoint {
  x: number;
  y: number;
}

// State at the start of a drag/pinch. Movement is always calculated relative to
// this, and it is replaced whenever a finger is added or removed.
interface IGesture {
  mid: IPoint;
  distance: number;
  position: IPoint;
  zoom: number;
  center: IPoint;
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
  alignBottom,
  setZoom,
  debouncedScrollReset,
  onLeft,
  onRight,
  isVideo,
}) => {
  const [defaultZoom, setDefaultZoom] = useState(1);
  const [positionX, setPositionX] = useState(0);
  const [positionY, setPositionY] = useState(0);
  const [imageWidth, setImageWidth] = useState(width);
  const [imageHeight, setImageHeight] = useState(height);
  const [boxWidth, setBoxWidth] = useState(0);
  const [boxHeight, setBoxHeight] = useState(0);
  const dimensionsProvided = width > 0 && height > 0;

  const resetPositionRef = useRef(resetPosition);

  const container = useRef<HTMLDivElement>(null);
  const wrapper = useRef<HTMLDivElement>(null);
  const pointers = useRef(new Map<number, IPoint>());
  const gesture = useRef<IGesture>();
  const pointerType = useRef("mouse");
  const dragged = useRef(false);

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

  const minMaxY = useCallback(
    (appliedZoom: number) => {
      let minY: number, maxY: number;
      const inBounds = appliedZoom * imageHeight <= boxHeight;

      // NOTE: I don't even know how these work, but they do
      if (!inBounds) {
        if (imageHeight > boxHeight) {
          minY =
            (appliedZoom * imageHeight - imageHeight) / 2 -
            appliedZoom * imageHeight +
            boxHeight;
          maxY = (appliedZoom * imageHeight - imageHeight) / 2;
        } else {
          minY = (boxHeight - appliedZoom * imageHeight) / 2;
          maxY = (appliedZoom * imageHeight - boxHeight) / 2;
        }
      } else {
        minY = Math.min((boxHeight - imageHeight) / 2, 0);
        maxY = minY;
      }

      return [minY, maxY];
    },
    [imageHeight, boxHeight]
  );

  const calculateInitialPosition = useCallback(
    (appliedZoom: number) => {
      // Center image from container's center
      const newPositionX = Math.min((boxWidth - imageWidth) / 2, 0);
      let newPositionY: number;

      if (displayMode === GQL.ImageLightboxDisplayMode.FitXy) {
        newPositionY = Math.min((boxHeight - imageHeight) / 2, 0);
      } else {
        // otherwise, align image with container
        const [minY, maxY] = minMaxY(appliedZoom);
        if (!alignBottom) {
          newPositionY = maxY;
        } else {
          newPositionY = minY;
        }
      }

      return [newPositionX, newPositionY];
    },
    [
      displayMode,
      boxWidth,
      imageWidth,
      boxHeight,
      imageHeight,
      alignBottom,
      minMaxY,
    ]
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

    const [minY, maxY] = minMaxY(zoom * defaultZoom);

    const scrollable = positionY !== maxY || positionY !== minY;

    let newPositionY: number;
    if (infinite) {
      newPositionY = positionY - ev.deltaY / SCROLL_PAN_FACTOR;
    } else {
      newPositionY =
        positionY + (ev.deltaY < 0 ? SCROLL_PAN_STEP : -SCROLL_PAN_STEP);
    }

    // #2389 - if scroll up and at top, then go to previous image
    // if scroll down and at bottom, then go to next image
    if (newPositionY > maxY && positionY === maxY) {
      onLeftScroll(ev, scrollable, infinite);
    } else if (newPositionY < minY && positionY === minY) {
      onRightScroll(ev, scrollable, infinite);
    } else {
      scrollAttempts.current = 0;

      // ensure image doesn't go offscreen
      newPositionY = Math.max(newPositionY, minY);
      newPositionY = Math.min(newPositionY, maxY);

      setPositionY(newPositionY);
    }

    ev.stopPropagation();
  }

  function onImageScroll(ev: React.WheelEvent) {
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
        setZoom(zoom * percent);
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
      ? {
          ...getPointers(),
          position: { x: positionX, y: positionY },
          zoom,
          center: getCenter(),
        }
      : undefined;
  }

  // zooms and moves so that the image point at start.mid ends up at mid
  function transformFrom(
    start: Omit<IGesture, "distance">,
    mid: IPoint,
    newZoom: number
  ) {
    const ratio = newZoom === start.zoom ? 1 : setZoom(newZoom) / start.zoom;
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
  }

  function onPointerDown(ev: React.PointerEvent) {
    if (ev.button !== 0 || !current) return;

    if (pointers.current.size === 0) {
      dragged.current = false;
    } else {
      // multi-touch is never a click
      dragged.current = true;
    }
    pointerType.current = ev.pointerType;

    // capture on the target so that the resulting click keeps its target
    (ev.target as Element).setPointerCapture(ev.pointerId);
    pointers.current.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
    startGesture();
  }

  function onPointerMove(ev: React.PointerEvent) {
    const start = gesture.current;
    if (!start || !pointers.current.has(ev.pointerId)) return;

    pointers.current.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });

    const { mid, distance } = getPointers();
    if (Math.hypot(mid.x - start.mid.x, mid.y - start.mid.y) > DRAG_THRESHOLD) {
      dragged.current = true;
    }

    // render immediately - otherwise lifting a finger may start the next gesture
    // from an outdated position
    flushSync(() =>
      transformFrom(
        start,
        mid,
        start.distance ? (start.zoom * distance) / start.distance : start.zoom
      )
    );
  }

  function onPointerEnd(ev: React.PointerEvent) {
    // restart from the remaining finger, so that the image doesn't jump
    if (pointers.current.delete(ev.pointerId)) startGesture();
  }

  function getClickZone(clientX: number) {
    const rect = wrapper.current!.getBoundingClientRect();

    if (pointerType.current !== "mouse") {
      return clientX < rect.x + rect.width / 2 ? "left" : "right";
    }

    // use the visible part of the image, since it may extend offscreen
    const left = Math.max(rect.left, 0);
    const right = Math.min(rect.right, window.innerWidth);
    const fraction = (clientX - left) / (right - left);
    if (fraction < 1 / 3) return "left";
    if (fraction > 2 / 3) return "right";
    return "middle";
  }

  function onImageHover(ev: React.PointerEvent<HTMLElement>) {
    if (ev.pointerType !== "mouse" || ev.buttons) return;

    pointerType.current = ev.pointerType;
    const zoomCursor = zoom === 1 ? "zoom-in" : "zoom-out";
    ev.currentTarget.style.cursor =
      getClickZone(ev.clientX) === "middle" ? zoomCursor : "";
  }

  function onImageClick(ev: React.MouseEvent) {
    if (dragged.current) return;

    switch (getClickZone(ev.clientX)) {
      case "left":
        onLeft();
        break;
      case "right":
        onRight();
        break;
      case "middle": {
        if (!current) return;

        if (zoom !== 1) {
          setZoom(1);
          const [x, y] = calculateInitialPosition(defaultZoom);
          setPositionX(x);
          setPositionY(y);
          return;
        }

        const mid = { x: ev.clientX, y: ev.clientY };
        transformFrom(
          {
            mid,
            position: { x: positionX, y: positionY },
            zoom,
            center: getCenter(),
          },
          mid,
          CLICK_ZOOM
        );
      }
    }
  }

  function onContainerClick(ev: React.MouseEvent) {
    // clicking the background closes the lightbox - dragging it shouldn't
    if (dragged.current) ev.stopPropagation();
  }

  const ImageView = isVideo ? "video" : "img";

  return (
    <div
      ref={container}
      className={`${CLASSNAME_IMAGE}`}
      onWheel={(e) => onContainerScroll(e)}
      onClick={onContainerClick}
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
            transform: `translate(${positionX}px, ${positionY}px) scale(${
              defaultZoom * zoom
            })`,
          }}
        >
          <source srcSet={src} media="(min-width: 800px)" />
          {/* XXbiome-ignore jsx-a11y/no-noninteractive-element-interactions */}
          <ImageView
            loop={isVideo}
            src={src}
            alt=""
            draggable={false}
            onWheel={current ? (e) => onImageScroll(e) : undefined}
            onClick={onImageClick}
            onPointerMove={onImageHover}
          />
        </div>
      ) : undefined}
    </div>
  );
};
