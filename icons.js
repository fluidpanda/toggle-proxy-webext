"use strict";

// --- SVG path data (Font Awesome icons) ---
const SVG = {
  // fa-times-circle: circle with X
  none: {
    d: "M256 8C119 8 8 119 8 256s111 248 248 248 248-111 248-248S393 8 256 8zm121.6 313.1c4.7 4.7 4.7 12.3 0 17L338 377.6c-4.7 4.7-12.3 4.7-17 0L256 312l-65.1 65.6c-4.7 4.7-12.3 4.7-17 0L134.4 338c-4.7-4.7-4.7-12.3 0-17l65.6-65-65.6-65.1c-4.7-4.7-4.7-12.3 0-17l39.6-39.6c4.7-4.7 12.3-4.7 17 0l65 65.7 65.1-65.6c4.7-4.7 12.3-4.7 17 0l39.6 39.6c4.7 4.7 4.7 12.3 0 17L312 256l65.6 65.1z",
    w: 512, h: 512
  },
  // fa-desktop: monitor with stand
  manual: {
    d: "M96 64h448v352h64V40c0-22.06-17.94-40-40-40H72C49.94 0 32 17.94 32 40v376h64V64zm528 384H480v-64H288v64H16c-8.84 0-16 7.16-16 16v32c0 8.84 7.16 16 16 16h608c8.84 0 16-7.16 16-16v-32c0-8.84-7.16-16-16-16z",
    w: 640, h: 512
  },
  // fa-exclamation-triangle: warning
  error: {
    d: "M569.517 440.013C587.975 472.007 564.806 512 527.94 512H48.054c-36.937 0-59.999-40.055-41.577-71.987L246.423 23.985c18.467-32.009 64.72-31.951 83.154 0l239.94 416.028zM288 354c-25.405 0-46 20.595-46 46s20.595 46 46 46 46-20.595 46-46-20.595-46-46-46zm-43.673-165.346l7.418 136c.347 6.364 5.609 11.346 11.982 11.346h48.546c6.373 0 11.635-4.982 11.982-11.346l7.418-136c.375-6.874-5.098-12.654-11.982-12.654h-63.383c-6.884 0-12.356 5.78-11.981 12.654z",
    w: 576, h: 512
  }
};

// --- Icon rendering ---
let iconColor = "black";

function drawSvgPath(ctx, svg, x, y, maxW, maxH, color) {
  const scale = Math.min(maxW / svg.w, maxH / svg.h);
  const w = svg.w * scale;
  const h = svg.h * scale;
  ctx.save();
  ctx.translate(x + (maxW - w) / 2, y + (maxH - h) / 2);
  ctx.scale(scale, scale);
  ctx.fillStyle = color;
  ctx.fill(new Path2D(svg.d));
  ctx.restore();
}

function renderIcon(state, size) {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");

  if (state === "none") {
    // Original proportions: 512x512 in 640x640 space (~80%, 10% padding)
    const pad = size * 0.1;
    const inner = size - pad * 2;
    drawSvgPath(ctx, SVG.none, pad, pad, inner, inner, iconColor);
  } else {
    // Full-size monitor (640x512 fills width, vertically centered)
    drawSvgPath(ctx, SVG.manual, 0, 0, size, size, iconColor);


  }

  return ctx.getImageData(0, 0, size, size);
}

function renderErrorIcon(color, size) {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  drawSvgPath(ctx, SVG.error, 0, 0, size, size, color);
  return ctx.getImageData(0, 0, size, size);
}

function setIcon(tabId, state) {
  const render = size => renderIcon(state, size);
  return browser.browserAction.setIcon({
    tabId,
    imageData: { 16: render(16), 32: render(32), 64: render(64) }
  });
}
