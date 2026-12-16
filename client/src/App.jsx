import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  renderSegment,
  getTrainingDescription,
  getContentTypeLabel,
} from "./contentTypes/index.js";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  ArticleIcon,
  CheckIcon,
  ChevronIcon,
  ClockIcon,
  CopyIcon,
  ExternalLinkIcon,
  RefreshIcon,
  FolderIcon,
  LinkIcon,
  LogoMark,
  PlusIcon,
  TrophyIcon,
  VideoIcon,
} from "./components/Icons.jsx";
import Confetti from "./components/Confetti.jsx";
import Library from "./components/Library.jsx";
import MarginHandles from "./components/MarginHandles.jsx";
import ReaderSettings from "./components/ReaderSettings.jsx";
import { useCodeCopyButtons } from "./hooks/useCodeCopyButtons.js";
import { useHeadingAnchors } from "./hooks/useHeadingAnchors.js";
import { useLiveUpdates } from "./hooks/useLiveUpdates.js";
import { useMermaidDiagrams } from "./hooks/useMermaidDiagrams.js";
import { useReaderSettings } from "./hooks/useReaderSettings.js";
import { useReadingMargins } from "./hooks/useReadingMargins.js";
import { useUpdatedMarks } from "./hooks/useUpdatedMarks.js";
import { useTrainingSource } from "./trainingSource/index.js";
import { formatShortDateTime } from "./utils/formatDate.js";
import {
  buildAnchorIndex,
  findAnchorElement,
  resolveAnchor,
  samePageAnchor,
} from "./utils/anchors.js";
import {
  changedBlocks,
  findBlock,
  listBlocks,
  locatePosition,
  mapCompleted,
  readPosition,
} from "./utils/readingPosition.js";
import "./App.css";

const DEFAULT_TITLE = "Sliced Learning";
// How long the "Updated to the latest version" notice stays up
const UPDATE_NOTICE_MS = 20000;

const EXAMPLES = [
  {
    label: "Paul Graham essay",
    url: "https://paulgraham.com/greatwork.html",
    type: "article",
  },
  {
    label: "Wikipedia article",
    url: "https://en.wikipedia.org/wiki/Spaced_repetition",
    type: "article",
  },
  {
    label: "Stanford commencement talk",
    url: "https://www.youtube.com/watch?v=UF8uR6Z6KLc",
    type: "video",
  },
];

const TYPE_ICONS = {
  article: ArticleIcon,
  video: VideoIcon,
  drive: FolderIcon,
};

const ContentTypeIcon = ({ type }) => {
  const Icon = TYPE_ICONS[type] ?? ArticleIcon;
  return <Icon />;
};

const isEditableTarget = (target) => {
  if (!target) {
    return false;
  }
  const tagName = target.tagName;
  return (
    tagName === "INPUT" ||
    tagName === "TEXTAREA" ||
    tagName === "SELECT" ||
    target.isContentEditable
  );
};

const defaultState = {
  training: null,
  activeIndex: 0,
  completed: [],
};

const normalizeCompleted = (segments = [], completed = []) => {
  return segments.map((_, index) => Boolean(completed[index]));
};

const segmentDurationMinutes = (segment, fallbackMinutes) => {
  const estimated = Number(segment?.estimatedMinutes);
  if (Number.isFinite(estimated) && estimated >= 0) {
    return estimated;
  }
  const start = Number(segment?.startSeconds);
  const end = Number(segment?.endSeconds);
  if (Number.isFinite(start) && Number.isFinite(end) && end > start) {
    return (end - start) / 60;
  }
  return fallbackMinutes;
};

const clampActiveIndex = (activeIndex = 0, segmentsLength = 0) => {
  if (!Number.isInteger(activeIndex)) {
    return 0;
  }
  if (!segmentsLength) {
    return 0;
  }
  return Math.min(Math.max(activeIndex, 0), Math.max(segmentsLength - 1, 0));
};

const parseSegmentHtml = (html) =>
  new DOMParser().parseFromString(`<body>${html}</body>`, "text/html").body;

const formatTime = (date) =>
  date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

const arraysEqual = (left = [], right = []) => {
  if (left.length !== right.length) {
    return false;
  }
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) {
      return false;
    }
  }
  return true;
};

function App() {
  const trainingSource = useTrainingSource();
  const { capabilities } = trainingSource;
  const [url, setUrl] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [{ training, activeIndex, completed }, setTrainingState] = useState(
    defaultState,
  );
  const [copyStatus, setCopyStatus] = useState("");
  const [segmentsOpen, setSegmentsOpen] = useState(false);
  const [confettiBurst, setConfettiBurst] = useState(0);
  const [captureChoiceBusy, setCaptureChoiceBusy] = useState(false);
  const [readerSettings, updateReaderSettings] = useReaderSettings();
  const setReadingMargins = useCallback(
    (margins) => updateReaderSettings({ margins }),
    [updateReaderSettings],
  );
  const readingMargins = useReadingMargins(readerSettings.margins, setReadingMargins);
  const hydratingRef = useRef(false);
  const lastPersistRef = useRef(null);
  const segmentViewRef = useRef(null);
  const previousIndexRef = useRef(null);
  const pendingAnchorRef = useRef(null);
  const openedAnchorRef = useRef(null);
  // Live updates: where to put the reader back after the content changed,
  // which blocks changed, and whether "Show" is waiting for its segment
  const restorePositionRef = useRef(null);
  const showChangeRef = useRef(false);
  const [updateNotice, setUpdateNotice] = useState(null);

  const activeSegment = useMemo(() => {
    if (!training) {
      return null;
    }
    return training.segments[activeIndex];
  }, [activeIndex, training]);

  const hydrateTraining = useCallback(
    (incomingTraining, sourceValue) => {
      if (!incomingTraining) {
        return;
      }

      const segments = Array.isArray(incomingTraining.segments)
        ? incomingTraining.segments
        : [];
      const normalizedCompleted = normalizeCompleted(
        segments,
        incomingTraining.progress?.completed,
      );
      const normalizedActiveIndex = clampActiveIndex(
        incomingTraining.progress?.activeIndex,
        segments.length,
      );

      const hydratedTraining = {
        ...incomingTraining,
        progress: {
          completed: normalizedCompleted,
          activeIndex: normalizedActiveIndex,
        },
      };

      hydratingRef.current = true;
      setTrainingState({
        training: hydratedTraining,
        activeIndex: normalizedActiveIndex,
        completed: normalizedCompleted,
      });

      if (sourceValue) {
        setUrl(sourceValue);
      }

      setCopyStatus("");
    },
    [setTrainingState, setUrl, setCopyStatus],
  );

  const processUrl = async (rawUrl) => {
    if (!rawUrl.trim()) {
      setError("Please paste a valid article, YouTube, or Google Drive folder link.");
      return;
    }

    try {
      setError("");
      setLoading(true);
      const trimmedUrl = rawUrl.trim();
      const payload = await trainingSource.process(trimmedUrl);
      hydrateTraining(payload, trimmedUrl);
    } catch (requestError) {
      setTrainingState(defaultState);
      setError(requestError.message || "Unable to process the URL.");
    } finally {
      setLoading(false);
    }
  };

  const handleSubmit = (event) => {
    event.preventDefault();
    processUrl(url);
  };

  const handleExample = (exampleUrl) => {
    setUrl(exampleUrl);
    processUrl(exampleUrl);
  };

  const handleNext = useCallback(() => {
    if (!training) {
      return;
    }

    // Celebrate only when this click marks the last unfinished segment done
    const finishesTraining =
      !completed[activeIndex] &&
      training.segments.every((_, index) => index === activeIndex || completed[index]);
    if (finishesTraining) {
      setConfettiBurst((count) => count + 1);
    }

    setTrainingState((previous) => {
      if (!previous.training) {
        return previous;
      }

      const nextCompleted = [...previous.completed];
      nextCompleted[previous.activeIndex] = true;
      const isLast =
        previous.activeIndex === previous.training.segments.length - 1;
      const nextActiveIndex = isLast
        ? previous.activeIndex
        : previous.activeIndex + 1;

      const nextTraining = {
        ...previous.training,
        progress: {
          completed: nextCompleted,
          activeIndex: nextActiveIndex,
        },
      };

      return {
        ...previous,
        training: nextTraining,
        completed: nextCompleted,
        activeIndex: nextActiveIndex,
      };
    });
  }, [training, activeIndex, completed]);

  const handlePrevious = useCallback(() => {
    if (!training) {
      return;
    }

    setTrainingState((previous) => {
      if (!previous.training) {
        return previous;
      }

      const nextActiveIndex = Math.max(previous.activeIndex - 1, 0);

      if (nextActiveIndex === previous.activeIndex) {
        return previous;
      }

      const nextTraining = {
        ...previous.training,
        progress: {
          ...(previous.training.progress ?? {
            completed: previous.completed,
          }),
          activeIndex: nextActiveIndex,
        },
      };

      return {
        ...previous,
        training: nextTraining,
        activeIndex: nextActiveIndex,
      };
    });
  }, [training]);

  const handleSelectSegment = (index) => {
    setSegmentsOpen(false);
    if (!training) {
      return;
    }

    setTrainingState((previous) => ({
      ...previous,
      training: previous.training
        ? {
            ...previous.training,
            progress: {
              completed: previous.completed,
              activeIndex: index,
            },
          }
        : previous.training,
      activeIndex: index,
    }));
  };

  // Anchors of the original page: which segment holds each element id
  const segments = training?.segments;
  const anchorIndex = useMemo(() => buildAnchorIndex(segments), [segments]);

  const scrollToAnchor = useCallback((id, behavior) => {
    const node = findAnchorElement(segmentViewRef.current, id);
    if (!node) {
      return;
    }
    const prefersReducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    node.scrollIntoView({
      behavior: behavior || (prefersReducedMotion ? "auto" : "smooth"),
      block: "start",
    });
  }, []);

  // A link to a section of the same page moves inside the training (to the
  // segment that holds the section) instead of opening the original page
  const handleContentClick = (event) => {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey
    ) {
      return;
    }
    const link = event.target.closest?.("a[href]");
    const id = link && samePageAnchor(link.getAttribute("href"), training?.sourceUrl);
    const match = resolveAnchor(anchorIndex, id);
    if (!match) {
      return;
    }
    event.preventDefault();
    if (match.segmentIndex === activeIndex) {
      scrollToAnchor(match.id);
      return;
    }
    pendingAnchorRef.current = match.id;
    handleSelectSegment(match.segmentIndex);
  };

  const handleReset = () => {
    setTrainingState(defaultState);
    setUrl("");
    setError("");
    setCopyStatus("");
    setSegmentsOpen(false);
  };

  // A newer capture of this page is waiting (extension): keep the saved
  // training and its progress, or slice the new capture and start over
  const handleKeepSaved = async () => {
    setCaptureChoiceBusy(true);
    try {
      await trainingSource.keepSavedTraining(training);
      setTrainingState((previous) =>
        previous.training
          ? { ...previous, training: { ...previous.training, pendingCapture: null } }
          : previous,
      );
    } catch (keepError) {
      setError(keepError.message || "Unable to keep the saved training.");
    } finally {
      setCaptureChoiceBusy(false);
    }
  };

  const handleReslice = async () => {
    setCaptureChoiceBusy(true);
    try {
      setError("");
      const payload = await trainingSource.resliceTraining(training);
      setSegmentsOpen(false);
      hydrateTraining(payload);
    } catch (resliceError) {
      setError(resliceError.message || "Unable to re-slice the page.");
    } finally {
      setCaptureChoiceBusy(false);
    }
  };

  // Keyboard navigation: arrow keys move between segments
  useEffect(() => {
    // A page read without slicing has nothing to move between
    if (!training || training.unsliced) {
      return undefined;
    }

    const handleKeyDown = (event) => {
      if (
        event.defaultPrevented ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        isEditableTarget(event.target)
      ) {
        return;
      }
      if (event.key === "ArrowRight") {
        handleNext();
      } else if (event.key === "ArrowLeft") {
        handlePrevious();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [training, handleNext, handlePrevious]);

  // Draw Mermaid diagrams once the segment HTML is in the DOM
  useMermaidDiagrams(segmentViewRef, activeSegment);
  // and give every other code block a copy button
  useCodeCopyButtons(segmentViewRef, activeSegment);
  // and every heading that kept its anchor a link icon
  useHeadingAnchors(segmentViewRef, activeSegment, training?.sourceUrl);

  // Bring the new segment into view when the learner moves between segments
  useEffect(() => {
    if (!training) {
      previousIndexRef.current = null;
      return;
    }

    const previousIndex = previousIndexRef.current;
    previousIndexRef.current = activeIndex;

    if (previousIndex === null || previousIndex === activeIndex) {
      return;
    }
    // A same-page link is moving to a section of this segment (the effect
    // below). Scrolling to the segment top as well would run on after that
    // jump whenever the section sits too near the page end to reach the top.
    // The same goes for a live update putting the reader back in place, and
    // for "Show" going to the first change
    if (pendingAnchorRef.current || restorePositionRef.current || showChangeRef.current) {
      return;
    }

    const node = segmentViewRef.current;
    if (node && node.getBoundingClientRect().top < 0) {
      const prefersReducedMotion = window.matchMedia?.(
        "(prefers-reduced-motion: reduce)",
      ).matches;
      node.scrollIntoView({
        behavior: prefersReducedMotion ? "auto" : "smooth",
        block: "start",
      });
    }
  }, [training, activeIndex]);

  // After a same-page link moved to another segment, go to its section,
  // without animation since the content has just changed
  useEffect(() => {
    const id = pendingAnchorRef.current;
    if (!id) {
      return;
    }
    pendingAnchorRef.current = null;
    scrollToAnchor(id, "instant");
  }, [activeIndex, scrollToAnchor]);

  // A page read without slicing opens at the section its address pointed to
  // (training.initialAnchor, set by the source), once per capture
  const initialAnchor = training?.initialAnchor || "";
  const initialAnchorToken = initialAnchor
    ? `${training.storageKey}|${training.pendingCapture?.capturedAt || training.capturedAt}|${initialAnchor}`
    : "";
  useEffect(() => {
    if (!initialAnchorToken || openedAnchorRef.current === initialAnchorToken) {
      return;
    }
    openedAnchorRef.current = initialAnchorToken;
    const match = resolveAnchor(anchorIndex, initialAnchor);
    if (!match || match.segmentIndex !== activeIndex) {
      return;
    }
    // Again shortly after, since diagrams drawn after the first paint move
    // the text below them
    scrollToAnchor(match.id, "instant");
    setTimeout(() => scrollToAnchor(match.id, "instant"), 600);
  }, [initialAnchorToken, initialAnchor, anchorIndex, activeIndex, scrollToAnchor]);

  // Live updates (sources with `liveUpdates`): the original page changed and
  // its new version replaces the training. The reader stays on the block
  // they were reading, at the same height on screen, and finished segments
  // stay finished.
  const latestStateRef = useRef({ training, activeIndex, completed });
  useEffect(() => {
    latestStateRef.current = { training, activeIndex, completed };
  });

  const applyLiveUpdate = useCallback(
    async (update) => {
      const current = latestStateRef.current;
      if (!current.training || !trainingSource.liveUpdates) {
        return;
      }
      const oldBlocks = listBlocks(current.training.segments, parseSegmentHtml);
      const newBlocks = listBlocks(update.payload.segments, parseSegmentHtml);
      const position = readPosition(
        segmentViewRef.current?.querySelector(".article-segment-content"),
        current.activeIndex,
      );
      const located = locatePosition(oldBlocks, newBlocks, position);
      const segmentCount = update.payload.segments.length;
      const changes = changedBlocks(oldBlocks, newBlocks);
      try {
        const next = await trainingSource.liveUpdates.apply(current.training, update, {
          completed: mapCompleted(oldBlocks, current.completed, newBlocks, segmentCount),
          activeIndex: located
            ? located.segmentIndex
            : clampActiveIndex(current.activeIndex, segmentCount),
        });
        restorePositionRef.current = located ? { located, offset: position.offset } : null;
        setUpdateNotice({
          key: next.storageKey,
          at: new Date(),
          count: changes.count,
          removed: changes.removed,
          texts: changes.texts,
          firstSegmentIndex: changes.firstSegmentIndex,
          dismissed: false,
        });
        hydrateTraining(next);
      } catch (updateError) {
        console.error("Unable to update the training", updateError);
      }
    },
    [trainingSource, hydrateTraining],
  );

  const liveUpdates = useLiveUpdates({
    source: trainingSource,
    training,
    onUpdate: applyLiveUpdate,
  });

  // Put the block the reader was on back at the same height. Again shortly
  // after, since diagrams and code buttons drawn after the first paint move
  // the text, unless the reader has scrolled in the meantime.
  useLayoutEffect(() => {
    const restore = restorePositionRef.current;
    if (!restore) {
      return undefined;
    }
    let lastScroll = null;
    const place = () => {
      const node = findBlock(
        segmentViewRef.current?.querySelector(".article-segment-content"),
        restore.located,
      );
      if (!node || (lastScroll !== null && Math.abs(window.scrollY - lastScroll) > 2)) {
        return;
      }
      const previousMargin = node.style.scrollMarginTop;
      node.style.scrollMarginTop = `${restore.offset}px`;
      node.scrollIntoView({ behavior: "instant", block: "start" });
      node.style.scrollMarginTop = previousMargin;
      lastScroll = window.scrollY;
    };
    place();
    const timers = [150, 600].map((delay) => setTimeout(place, delay));
    const done = setTimeout(() => {
      restorePositionRef.current = null;
    }, 650);
    return () => {
      timers.forEach(clearTimeout);
      clearTimeout(done);
    };
  }, [training]);

  // The notice hides by itself; the marks in the text stay
  const noticeAt = updateNotice && !updateNotice.dismissed ? updateNotice.at : null;
  useEffect(() => {
    if (!noticeAt) {
      return undefined;
    }
    const timer = setTimeout(
      () => setUpdateNotice((previous) => (previous ? { ...previous, dismissed: true } : previous)),
      UPDATE_NOTICE_MS,
    );
    return () => clearTimeout(timer);
  }, [noticeAt]);

  // Mark what the update changed in the shown segment
  const updatedTexts =
    updateNotice && updateNotice.key === training?.storageKey ? updateNotice.texts : null;
  const handleMarked = useCallback((firstMarked) => {
    if (!showChangeRef.current) {
      return;
    }
    showChangeRef.current = false;
    firstMarked?.scrollIntoView({ behavior: "instant", block: "center" });
  }, []);
  useUpdatedMarks(segmentViewRef, activeSegment, updatedTexts, handleMarked);

  // "Show": go to the first block the update changed
  const handleShowChange = () => {
    if (!updateNotice || updateNotice.firstSegmentIndex === null) {
      return;
    }
    if (updateNotice.firstSegmentIndex === activeIndex) {
      const prefersReducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      segmentViewRef.current
        ?.querySelector(".is-updated")
        ?.scrollIntoView({ behavior: prefersReducedMotion ? "auto" : "smooth", block: "center" });
      return;
    }
    showChangeRef.current = true;
    handleSelectSegment(updateNotice.firstSegmentIndex);
  };

  // Open the training the source asks for on mount (for the web source, a
  // shared ?source=&segment= link or an old ?share= link)
  useEffect(() => {
    const request = trainingSource.readInitialRequest?.();
    if (!request) {
      return;
    }

    const loadInitialTraining = async () => {
      try {
        setError("");
        setLoading(true);
        const payload = await trainingSource.load(request);
        hydrateTraining(payload, request.source);
      } catch (loadError) {
        setTrainingState(defaultState);
        setError(loadError.message || "Unable to load the training.");
      } finally {
        setLoading(false);
      }
    };

    loadInitialTraining();
  }, [hydrateTraining, trainingSource]);

  useEffect(() => {
    trainingSource.syncLocation?.(training, { activeIndex, completed });
  }, [trainingSource, training, activeIndex, completed]);

  // Update document title and meta tags when training is loaded
  useEffect(() => {
    if (typeof document === "undefined") {
      return;
    }

    if (training?.title) {
      // Update document title with course title
      document.title = training.title;

      // Update or create Open Graph meta tags for better sharing
      const updateMetaTag = (property, content) => {
        let meta = document.querySelector(`meta[property="${property}"]`);
        if (!meta) {
          meta = document.createElement("meta");
          meta.setAttribute("property", property);
          document.head.appendChild(meta);
        }
        meta.setAttribute("content", content);
      };

      const updateMetaName = (name, content) => {
        let meta = document.querySelector(`meta[name="${name}"]`);
        if (!meta) {
          meta = document.createElement("meta");
          meta.setAttribute("name", name);
          document.head.appendChild(meta);
        }
        meta.setAttribute("content", content);
      };

      // Set Open Graph title
      updateMetaTag("og:title", training.title);

      // Set Open Graph description
      const description = getTrainingDescription(training);
      updateMetaTag("og:description", description);

      // Set Open Graph URL
      if (training.sourceUrl && capabilities.shareLinks) {
        const shareUrl =
          trainingSource.buildShareLink?.(training, { activeIndex }) ||
          training.sourceUrl;
        updateMetaTag("og:url", shareUrl);
      }

      // Set Open Graph type
      updateMetaTag("og:type", "website");

      // Set Twitter Card meta tags
      updateMetaName("twitter:card", "summary");
      updateMetaName("twitter:title", training.title);
      updateMetaName("twitter:description", description);
    } else {
      // Reset to default title when no training is loaded
      document.title = DEFAULT_TITLE;
    }
  }, [training, activeIndex, capabilities, trainingSource]);

  useEffect(() => {
    // The source decides whether and where progress is stored. The web source
    // only saves trainings the server knows by shareId; the web app also keeps
    // progress in the URL.
    if (!training) {
      lastPersistRef.current = null;
      return;
    }

    if (hydratingRef.current) {
      hydratingRef.current = false;
      lastPersistRef.current = {
        shareId: training.shareId,
        completed,
        activeIndex,
      };
      return;
    }

    const previous = lastPersistRef.current;

    if (
      previous &&
      previous.shareId === training.shareId &&
      previous.activeIndex === activeIndex &&
      arraysEqual(previous.completed, completed)
    ) {
      return;
    }

    const persist = async () => {
      try {
        lastPersistRef.current = {
          shareId: training.shareId,
          completed,
          activeIndex,
        };

        await trainingSource.saveProgress(training, { completed, activeIndex });
      } catch (persistError) {
        console.error("Unable to save progress", persistError);
      }
    };

    persist();
  }, [activeIndex, completed, training, trainingSource]);

  const shareLink = useMemo(() => {
    if (!capabilities.shareLinks || !trainingSource.buildShareLink) {
      return "";
    }
    return trainingSource.buildShareLink(training, { activeIndex, completed });
  }, [capabilities, trainingSource, training, activeIndex, completed]);

  useEffect(() => {
    if (!copyStatus) {
      return undefined;
    }

    const timerId = setTimeout(() => setCopyStatus(""), 2000);
    return () => clearTimeout(timerId);
  }, [copyStatus]);

  const copyLink = useCallback(async (link, successMessage) => {
    if (!link) {
      return;
    }

    try {
      if (
        typeof navigator !== "undefined" &&
        navigator.clipboard &&
        typeof navigator.clipboard.writeText === "function"
      ) {
        await navigator.clipboard.writeText(link);
      } else if (
        typeof window !== "undefined" &&
        typeof window.prompt === "function"
      ) {
        window.prompt("Copy this link", link);
      }
      setCopyStatus(successMessage);
    } catch (copyError) {
      console.error("Unable to copy link", copyError);
      setCopyStatus("Unable to copy link");
    }
  }, []);

  const handleCopyShareLink = useCallback(() => {
    copyLink(shareLink, "Link copied");
  }, [copyLink, shareLink]);

  const handleCopySourceLink = useCallback(() => {
    copyLink(training?.sourceUrl, "Original link copied");
  }, [copyLink, training]);

  const originalUrl =
    capabilities.openOriginal && training?.sourceUrl ? training.sourceUrl : "";

  const totalSegments = training?.segments.length ?? 0;
  const completedCount = completed.filter(Boolean).length;
  const allDone = totalSegments > 0 && completedCount === totalSegments;

  const progress = useMemo(() => {
    if (!totalSegments) {
      return 0;
    }
    return Math.round((completedCount / totalSegments) * 100);
  }, [completedCount, totalSegments]);

  const minutesLeft = useMemo(() => {
    if (!training?.segments.length) {
      return null;
    }
    const perSegment = Number(training.segmentMinutes);
    const fallbackMinutes =
      Number.isFinite(perSegment) && perSegment > 0 ? perSegment : null;

    // Count unread segments from the reader's position onwards, using each
    // segment's own length so the estimate moves with every step
    let total = 0;
    for (let index = activeIndex; index < training.segments.length; index += 1) {
      if (completed[index]) {
        continue;
      }
      const minutes = segmentDurationMinutes(training.segments[index], fallbackMinutes);
      if (minutes === null) {
        return null;
      }
      total += minutes;
    }
    return Math.round(total);
  }, [training, activeIndex, completed]);

  const urlForm = capabilities.urlInput ? (
    <form className="input-form" onSubmit={handleSubmit}>
      <label htmlFor="url-input">
        Paste an article, YouTube, or Google Drive folder link
      </label>
      <div className="field-row">
        {training?.sourceUrl ? (
          <button
            type="button"
            className="field-icon field-icon-button"
            onClick={handleCopySourceLink}
            aria-label="Copy original link"
            title="Copy original link"
          >
            <LinkIcon />
          </button>
        ) : (
          <span className="field-icon">
            <LinkIcon />
          </span>
        )}
        <input
          id="url-input"
          name="url"
          type="text"
          inputMode="url"
          autoComplete="off"
          autoCapitalize="off"
          spellCheck="false"
          placeholder="https://..."
          value={url}
          onChange={(event) => setUrl(event.target.value)}
          disabled={loading}
        />
        <button type="submit" disabled={loading}>
          {loading ? (
            <>
              <span className="button-spinner" aria-hidden="true" />
              <span className="visually-hidden">Processing</span>
            </>
          ) : (
            "Slice"
          )}
        </button>
      </div>
    </form>
  ) : null;

  const errorMessage = error ? (
    <p className="error-message" role="alert">
      {error}
    </p>
  ) : null;

  if (!training && capabilities.library) {
    return (
      <div className="app-shell is-landing">
        <header className="topbar">
          <button
            type="button"
            className="brand brand-button"
            onClick={handleReset}
            aria-label="Sliced Learning library"
          >
            <LogoMark />
            <span>Sliced Learning</span>
          </button>
          <ReaderSettings
            settings={readerSettings}
            onChange={updateReaderSettings}
            showTypography={false}
          />
        </header>
        <main className="landing library">
          <Library error={error} loading={loading} />
        </main>
      </div>
    );
  }

  if (!training) {
    return (
      <div className="app-shell is-landing">
        <header className="topbar">
          <button
            type="button"
            className="brand brand-button"
            onClick={handleReset}
            aria-label="Sliced Learning home"
          >
            <LogoMark />
            <span>Sliced Learning</span>
          </button>
          <ReaderSettings
            settings={readerSettings}
            onChange={updateReaderSettings}
            showTypography={false}
          />
        </header>

        <main className="landing">
          <section className="hero">
            <span className="eyebrow">Learn in focused slices</span>
            <h1>
              Turn long reads and videos into{" "}
              <span className="gradient-text">bite-sized lessons</span>
            </h1>
            <p className="hero-lede">
              Paste a link and get short, timed sections you can finish one at a
              time. Your progress lives in the link, so you can pick up on any
              device.
            </p>

            {(urlForm || errorMessage) && (
              <div className="hero-form">
                {urlForm}
                {errorMessage}
              </div>
            )}

            {loading ? (
              <div className="loading-card" role="status">
                <span className="loading-dot" aria-hidden="true" />
                <div>
                  <strong>Slicing your content</strong>
                  <p>Long videos and folders can take a few seconds.</p>
                </div>
              </div>
            ) : capabilities.examples ? (
              <div className="examples">
                <span className="examples-label">Try one:</span>
                {EXAMPLES.map((example) => (
                  <button
                    key={example.url}
                    type="button"
                    className="example-chip"
                    onClick={() => handleExample(example.url)}
                  >
                    <ContentTypeIcon type={example.type} />
                    {example.label}
                  </button>
                ))}
              </div>
            ) : null}
          </section>

          <section className="feature-grid" aria-label="Supported content">
            <article className="feature-card">
              <span className="feature-icon is-article">
                <ArticleIcon />
              </span>
              <h2>Articles</h2>
              <p>Long reads become ~2 minute sections with images, code, and quotes intact.</p>
            </article>
            <article className="feature-card">
              <span className="feature-icon is-video">
                <VideoIcon />
              </span>
              <h2>YouTube</h2>
              <p>Videos split into 10 minute chapters that start and stop at the right moment.</p>
            </article>
            <article className="feature-card">
              <span className="feature-icon is-drive">
                <FolderIcon />
              </span>
              <h2>Google Drive</h2>
              <p>Shared folders turn into a playlist, one file per section.</p>
            </article>
          </section>

          <section className="steps" aria-label="How it works">
            <div className="step">
              <span className="step-number">1</span>
              <div>
                <h3>Paste a link</h3>
                <p>Any public article, YouTube video, or Drive folder.</p>
              </div>
            </div>
            <div className="step">
              <span className="step-number">2</span>
              <div>
                <h3>Learn one slice at a time</h3>
                <p>Finish a section, tick it off, and move on.</p>
              </div>
            </div>
            <div className="step">
              <span className="step-number">3</span>
              <div>
                <h3>Share your spot</h3>
                <p>Copy the link to continue later or send it to a friend.</p>
              </div>
            </div>
          </section>
        </main>
      </div>
    );
  }

  const isLastSegment = activeIndex === totalSegments - 1;
  const typeLabel = getContentTypeLabel(training.type);
  const description =
    trainingSource.describeTraining?.(training) || getTrainingDescription(training);
  const trainingNotes = trainingSource.getTrainingNotes?.(training) ?? [];
  const isWide = Boolean(trainingSource.getLayout?.(training)?.wide);
  const pendingCapture = training.pendingCapture;
  // Read without slicing (extension): the whole page as one piece, so the
  // section list, progress and navigation are left out
  const unsliced = Boolean(training.unsliced);
  const readMinutes = unsliced ? Number(training.segments[0]?.estimatedMinutes) || null : null;
  const savedAt = formatShortDateTime(training.capturedAt);

  return (
    <div className="app-shell is-learning">
      {confettiBurst > 0 && <Confetti key={confettiBurst} />}
      <aside className="sidebar">
        <div className="sidebar-top">
          <button
            type="button"
            className="brand brand-button"
            onClick={handleReset}
            aria-label="Sliced Learning home"
          >
            <LogoMark />
            <span>Sliced Learning</span>
          </button>
          <div className="sidebar-actions">
            <ReaderSettings settings={readerSettings} onChange={updateReaderSettings} />
            {capabilities.urlInput && (
              <button
                type="button"
                className="new-button"
                onClick={handleReset}
                aria-label="Start a new training"
              >
                <PlusIcon />
                <span>New</span>
              </button>
            )}
          </div>
        </div>
        {urlForm && <div className="sidebar-form">{urlForm}</div>}
        {errorMessage}
        <div className="progress-panel">
          <div className="progress-header">
            <h2>{unsliced ? "Full page" : "Your progress"}</h2>
            <div className="progress-actions">
              {originalUrl && (
                <a
                  className="copy-link-button"
                  href={originalUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label="Open original"
                  title="Open original"
                >
                  <ExternalLinkIcon />
                </a>
              )}
              {shareLink && (
                <button
                  type="button"
                  className="copy-link-button"
                  onClick={handleCopyShareLink}
                  aria-label="Copy share link"
                  title="Copy share link"
                >
                  <CopyIcon />
                </button>
              )}
              {!unsliced && <span className="progress-percent">{progress}%</span>}
            </div>
          </div>
          {copyStatus && shareLink && (
            <p className="copy-feedback" role="status">
              {copyStatus}
            </p>
          )}
          {unsliced && (
            <p className="progress-stats">
              <ArticleIcon />
              Not sliced
              {readMinutes && (
                <>
                  <span className="dot-separator" aria-hidden="true">·</span>
                  <ClockIcon />~{readMinutes} min read
                </>
              )}
            </p>
          )}
          {!unsliced && (
          <>
          <div
            className="progress-bar"
            role="progressbar"
            aria-label="Training progress"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={progress}
          >
            <div className="progress-value" style={{ width: `${progress}%` }} />
          </div>
          <p className="progress-stats">
            <CheckIcon />
            {completedCount} of {totalSegments} done
            {minutesLeft !== null && minutesLeft > 0 && (
              <>
                <span className="dot-separator" aria-hidden="true">·</span>
                <ClockIcon />~{minutesLeft} min left
              </>
            )}
          </p>
          <button
            type="button"
            className="segments-toggle"
            aria-expanded={segmentsOpen}
            aria-controls="segments-list"
            onClick={() => setSegmentsOpen((open) => !open)}
          >
            {segmentsOpen ? "Hide sections" : `All ${totalSegments} sections`}
            <ChevronIcon />
          </button>
          <ul
            id="segments-list"
            className={`segments-list${segmentsOpen ? " is-open" : ""}`}
          >
            {training.segments.map((segment, index) => {
              const status = completed[index]
                ? "completed"
                : index === activeIndex
                ? "active"
                : "pending";
              const isCurrent = index === activeIndex;
              return (
                <li
                  key={segment.id}
                  className={`segment-item ${status}${isCurrent ? " is-current" : ""}`}
                >
                  <button
                    type="button"
                    onClick={() => handleSelectSegment(index)}
                    className="segment-trigger"
                    aria-current={isCurrent ? "step" : undefined}
                  >
                    <span className="segment-index">{index + 1}</span>
                    <span className="segment-label">{segment.label}</span>
                    {completed[index] && (
                      <span className="segment-check" aria-label="Completed">
                        ✓
                      </span>
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
          </>
          )}
          {liveUpdates.available && liveUpdates.access !== "unknown" && (
            <div className="live-updates">
              {liveUpdates.access === "needed" ? (
                <>
                  <button type="button" className="live-updates-enable" onClick={liveUpdates.enable}>
                    <RefreshIcon />
                    Keep up to date
                  </button>
                  <p className="live-updates-help">
                    Lets the reader check {liveUpdates.siteName} for changes to this page
                    and bring them in, keeping your place. Chrome asks once for the site.
                  </p>
                </>
              ) : (
                <>
                  <p
                    className={`live-updates-status is-${liveUpdates.pending ? "pending" : liveUpdates.phase}`}
                    role="status"
                    title={liveUpdates.error || undefined}
                  >
                    <span className="live-updates-dot" aria-hidden="true" />
                    {liveUpdates.pending
                      ? liveUpdates.pending.shrunk
                        ? "The page is much shorter now"
                        : "The page has changed"
                      : liveUpdates.phase === "checking"
                      ? "Checking for changes"
                      : liveUpdates.phase === "failed"
                      ? `Could not check at ${formatTime(liveUpdates.checkedAt)}`
                      : liveUpdates.checkedAt
                      ? `Up to date at ${formatTime(liveUpdates.checkedAt)}`
                      : liveUpdates.background
                      ? "Watching for changes"
                      : "Not checked yet"}
                  </p>
                  {liveUpdates.pending ? (
                    <button
                      type="button"
                      className="live-updates-action"
                      onClick={liveUpdates.applyPending}
                    >
                      Update
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="copy-link-button live-updates-check"
                      onClick={liveUpdates.checkNow}
                      disabled={liveUpdates.phase === "checking"}
                      aria-label="Check for changes now"
                      title="Check for changes now"
                    >
                      <RefreshIcon />
                    </button>
                  )}
                </>
              )}
            </div>
          )}
          {capabilities.urlInput && (
            <button className="reset-button" type="button" onClick={handleReset}>
              Start over
            </button>
          )}
        </div>
      </aside>

      <main
        ref={readingMargins.contentRef}
        className={["content", isWide && "is-wide", readingMargins.contentProps.className]
          .filter(Boolean)
          .join(" ")}
        style={readingMargins.contentProps.style}
      >
        {pendingCapture && (
          <section className="completion-banner capture-banner" role="status">
            <p className="capture-banner-text">
              {unsliced
                ? `Saved copy from ${savedAt || "an earlier capture"}. Continue, or Refresh from the page you just captured.`
                : `Saved training from ${savedAt || "an earlier capture"}. Continue, or Re-slice from the page you just captured.`}
            </p>
            <div className="completion-actions">
              <button
                type="button"
                className="ghost-button"
                onClick={handleKeepSaved}
                disabled={captureChoiceBusy}
              >
                Continue
              </button>
              <button
                type="button"
                className="primary-button"
                onClick={handleReslice}
                disabled={captureChoiceBusy}
              >
                {unsliced ? "Refresh" : "Re-slice"}
              </button>
            </div>
          </section>
        )}
        {allDone && !unsliced && (
          <section className="completion-banner" role="status">
            <span className="completion-icon">
              <TrophyIcon />
            </span>
            <div className="completion-text">
              <strong>You finished every section!</strong>
              <p>You are ready to slice something new.</p>
            </div>
            {capabilities.urlInput && (
              <div className="completion-actions">
                <button type="button" className="primary-button" onClick={handleReset}>
                  <PlusIcon />
                  New training
                </button>
              </div>
            )}
          </section>
        )}
        <div
          className={readingMargins.dragging ? "segment-view is-resizing" : "segment-view"}
          ref={segmentViewRef}
        >
          <MarginHandles margins={readingMargins} />
          <header className="segment-header">
            <div className="segment-heading">
              {typeLabel && (
                <span className={`type-pill is-${training.type}`}>
                  <ContentTypeIcon type={training.type} />
                  {typeLabel}
                </span>
              )}
              <h2>{training.title}</h2>
              <p className="segment-meta">{description}</p>
              {trainingNotes.map((note) => (
                <p
                  key={note.id}
                  className="segment-meta segment-note"
                  title={note.detail || undefined}
                >
                  {note.text}
                </p>
              ))}
            </div>
            {!unsliced && (
              <span className="segment-counter">
                Segment {activeIndex + 1} / {totalSegments}
              </span>
            )}
          </header>
          <section className="segment-body" key={activeIndex} onClick={handleContentClick}>
            {!unsliced && <h3>{activeSegment?.label}</h3>}
            {activeSegment && renderSegment(training.type, activeSegment, training)}
          </section>
          {!unsliced && (
          <footer className="segment-footer">
            <button
              type="button"
              className="ghost-button"
              onClick={handlePrevious}
              disabled={!totalSegments || activeIndex === 0}
            >
              <ArrowLeftIcon />
              Previous
            </button>
            <span className="keyboard-hint" aria-hidden="true">
              <kbd>←</kbd>
              <kbd>→</kbd> to navigate
            </span>
            <button
              type="button"
              className="primary-button"
              onClick={handleNext}
              disabled={totalSegments === 0 || (isLastSegment && completed[activeIndex])}
            >
              {isLastSegment
                ? completed[activeIndex]
                  ? "Completed"
                  : "Finish segment"
                : "Next"}
              {isLastSegment ? <CheckIcon /> : <ArrowRightIcon />}
            </button>
          </footer>
          )}
        </div>
        {updateNotice && !updateNotice.dismissed && updateNotice.key === training.storageKey && (
          <section className="completion-banner capture-banner update-banner" role="status">
            <p className="capture-banner-text">
              <strong>Updated to the latest version</strong> at {formatTime(updateNotice.at)}.{" "}
              {updateNotice.count > 0
                ? `${updateNotice.count} ${updateNotice.count === 1 ? "part is" : "parts are"} new or changed, marked in the text. You are where you left off.`
                : "Some text was removed. You are where you left off."}
            </p>
            <div className="completion-actions">
              {updateNotice.count > 0 && (
                <button type="button" className="ghost-button" onClick={handleShowChange}>
                  Show
                </button>
              )}
              <button
                type="button"
                className="ghost-button"
                onClick={() =>
                  setUpdateNotice((previous) => (previous ? { ...previous, dismissed: true } : previous))
                }
              >
                Dismiss
              </button>
            </div>
          </section>
        )}
      </main>
    </div>
  );
}

export default App;
