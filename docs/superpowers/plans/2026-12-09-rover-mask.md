# Rover Mask Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans to implement this plan task by task.

**Goal:** Show a Core ML silhouette for the locked rover while other selected vision features continue working.

**Architecture:** The tracker supplies a captured frame and the locked detection to a separate mask controller. The local Vite service runs MobileSAM in a dedicated Core ML process.

**Tech Stack:** JavaScript, Vite, Canvas, Swift, Core ML, Playwright.

- [x] Add five Vision controls in the frontend. Route both dependent switches through YOLO activation and clear their output when YOLO is disabled. Remove the obsolete LocateAnything integration.
- [x] Add a mask controller that crops captured pixels, limits concurrent inference, rejects stale replies, and maps the output back to the frame.
- [x] Extend the native runner with the pinned MobileSAM encoder and decoder. Compile the Swift runner and call the local mask endpoint with a real image.
- [x] Cover dependent toggles, concurrent mask and depth, and stale mask cleanup in the image integration test. Run the build and camera regressions.
