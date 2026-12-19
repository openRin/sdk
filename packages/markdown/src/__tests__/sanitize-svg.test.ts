import { describe, expect, test } from "bun:test";
import { sanitizeSvg } from "../sanitize/sanitize-svg.ts";

describe("sanitizeSvg", () => {
  test("preserves colors, gradients, filters, <style> backgrounds, @keyframes, SMIL animations, and XML casing", () => {
    const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg viewBox="0 0 64 64" preserveAspectRatio="xMidYMid meet">
  <defs>
    <linearGradient id="bg" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="64" y2="64">
      <stop offset="0%" stop-color="#ff6b9d"/>
      <stop offset="100%" stop-color="#5b8cff"/>
    </linearGradient>
    <filter id="glow"><feGaussianBlur stdDeviation="2"/></filter>
    <clipPath id="round"><circle cx="32" cy="32" r="30"/></clipPath>
  </defs>
  <style>
    .bg { background-color: #111; fill: url(#bg); }
    @keyframes spin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
    .ring { animation: spin 3s linear infinite; transform-origin: 32px 32px; }
  </style>
  <rect class="bg" width="64" height="64" rx="16" style="background: #fff; opacity: 0.95;"/>
  <g clip-path="url(#round)" filter="url(#glow)">
    <circle class="ring" cx="32" cy="32" r="18" fill="none" stroke="#fff" stroke-width="4">
      <animateTransform attributeName="transform" type="rotate" from="0 32 32" to="360 32 32" dur="4s" repeatCount="indefinite"/>
    </circle>
  </g>
</svg>`;

    const out = sanitizeSvg(svg);
    expect(out).toContain('xmlns="http://www.w3.org/2000/svg"');
    expect(out).toContain('viewBox="0 0 64 64"');
    expect(out).toContain('preserveAspectRatio="xMidYMid meet"');
    expect(out).toContain('<linearGradient id="bg" gradientUnits="userSpaceOnUse"');
    expect(out).toContain('<stop offset="0%" stop-color="#ff6b9d"/>');
    expect(out).toContain("<feGaussianBlur");
    expect(out).toContain("<clipPath");
    expect(out).toContain("<style>");
    expect(out).toContain("background-color: #111");
    expect(out).toContain("fill: url(#bg)");
    expect(out).toContain("@keyframes spin");
    expect(out).toContain("animation: spin 3s linear infinite");
    expect(out).toContain('style="background: #fff; opacity: 0.95"');
    expect(out).toContain("<animateTransform");
  });

  test("strips scripts, XXE doctypes, foreignObject, event handlers, external URLs, and unsafe SMIL targets", () => {
    const dirty = `<!DOCTYPE svg [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>
<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)" viewBox="0 0 10 10">
  <!-- hidden comment -->
  <script>alert(1)</script>
  <foreignObject width="10" height="10"><div>xss</div></foreignObject>
  <style>
    @import url("https://evil.example/a.css");
    .x { background: url(https://evil.example/bg.png); fill: url(#ok); }
  </style>
  <a href="javascript:alert(1)"><circle cx="5" cy="5" r="4" onclick="alert(2)"/></a>
  <use href="https://evil.example/sprite.svg#a"/>
  <set attributeName="href" to="javascript:alert(3)"/>
  <animate attributeName="onbegin" to="alert(4)"/>
  <rect fill="url(https://evil.example/grad.svg#g)" onbegin="alert(5)" width="5" height="5"/>
</svg>`;

    const out = sanitizeSvg(dirty);
    expect(out).not.toContain("<!DOCTYPE");
    expect(out).not.toContain("<!ENTITY");
    expect(out).not.toContain("<script");
    expect(out).not.toContain("foreignObject");
    expect(out).not.toContain("onload");
    expect(out).not.toContain("onclick");
    expect(out).not.toContain("onbegin");
    expect(out).not.toContain("javascript:");
    expect(out).not.toContain("@import");
    expect(out).not.toContain("evil.example");
    expect(out).not.toContain("<set");
    expect(out).not.toContain("<animate");
    expect(out).not.toContain("hidden comment");
    expect(out).toContain("fill: url(#ok)");
  });
});
