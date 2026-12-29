<!--
  This Source Code Form is subject to the terms of the Mozilla Public
  License, v. 2.0. If a copy of the MPL was not distributed with this
  file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
  // Every asset in scope as a point in 3D (three.js), placed by akm with groups alike in meaning near each other,
  // each group named beside its points by a label that stays the same size on screen. Drag turns it, right-drag or
  // Shift-drag moves it, the wheel zooms toward the pointer (the page never scrolls over the map), and the point nearest
  // the pointer, within a fixed reach on screen, names its asset on hover. Choosing a point or a group's name picks it:
  // the pick is ringed and haloed, named by a label that stays over everything, what it is joined to is ringed and lined,
  // and the rest fades. With the map focused, the left and right arrow keys step to the previous and next asset, and the
  // other keys turn and zoom the view. `place` is where each asset is drawn: when it changes (2D to 3D or back) every mark
  // moves there over 0.6 seconds, or at once under reduced motion. `flat` draws the points in one plane, which cannot
  // be turned.
  import Icon from "./Icon.svelte";
  import Notice from "./ui/Notice.svelte";
  import TechnicalDetails from "./ui/TechnicalDetails.svelte";
  import { LEVEL_STYLES } from "./link-levels";
  import { untrack, type Snippet } from "svelte";
  import { prefersReducedMotion } from "svelte/motion";
  import type { Group, Overview } from "./library-overview";

  let {
    o,
    place,
    flat = false,
    groupFigure = (g) => g.members.length.toLocaleString(),
    scope,
    groups,
    colourOf,
    size = null,
    lit,
    lines = [],
    levels = [[], [], []],
    emphasis = [],
    picked = -1,
    selected = "",
    related = [],
    onPick,
    onGroup,
    onStep,
    describe,
    label,
    legend,
  }: {
    o: Overview;
    /** Where each asset is drawn, three numbers per asset: akm's place, with the depth the page's lens gives it. */
    place: Float32Array;
    /** Every point is in one plane: the view faces it and cannot be turned. */
    flat?: boolean;
    /** The figure after a group's name; without it, how many assets the group has. */
    groupFigure?: (g: Group) => string;
    scope: readonly number[];
    groups: Group[];
    /** The colour token of an asset in the view. */
    colourOf: (i: number) => string;
    /** The figure a point's size stands for, per asset, with the largest in scope; null draws one size. */
    size?: { label: string; values: ArrayLike<number>; largest: number } | null;
    /** The assets drawn in full; the rest fade. Null: all in full. */
    lit: Set<number> | null;
    /** Lines, each between two assets (by index) or two groups (by key), with a weight from 0 to 1. */
    lines?: Array<{ from: number | string; to: number | string; weight: number; level?: 1 | 2 | 3 }>;
    /** The assets one, two and three joins from the pick, each ringed to match its lines. */
    levels?: [number[], number[], number[]];
    /** Assets ringed in a colour of their own, for a moment: what an event just touched. */
    emphasis?: Array<{ i: number; token: string }>;
    picked?: number;
    /** The chosen group's key, or "", and the keys of the groups joined to it. */
    selected?: string;
    related?: string[];
    /** Without these the map only shows: a point or a group's name is not chosen. */
    onPick?: (i: number) => void;
    onGroup?: (key: string) => void;
    /** The arrow keys on the focused map: -1 for the previous asset, 1 for the next. */
    onStep?: (direction: -1 | 1) => void;
    /** What an asset's colour and depth stand for, said after its name on hover and on the pick. */
    describe?: (i: number) => string;
    label: string;
    /** The key to the colours, in the row under the drawing, where it covers no point. */
    legend?: Snippet;
  } = $props();

  /** Where the camera starts, and returns to on reset. */
  const HOME = { position: [0, 60, 330], target: [0, 0, 0] } as const;
  /** A point is chosen from this far outside its drawn disc, at least this far from its middle, in screen pixels. */
  const SLACK = 6;
  const LEAST_REACH = 10;
  /** The drawn size of a point, in world units: the lit ones are larger. */
  const SIZE = { faded: 8, lit: 12 };
  /** How long, in seconds, a point new to the map takes to grow in. */
  const ARRIVE = 0.45;
  /** The renderer's clock, in seconds, which the points' shader reads; and when each asset arrived on the map. */
  const clock = { value: 0 };
  const arrived = new Map<number, number>();
  /** How far one key press turns the view, in radians, and how much closer or farther it zooms. */
  const TURN = Math.PI / 12;
  const ZOOM = 0.8;
  /** How many times its plain width a point is drawn for a share (0 to 1) of the largest figure: area grows with it. */
  const grown = (share: number) => 1 + 1.5 * Math.sqrt(share);
  const growOf = (i: number) => (size?.largest ? grown(size.values[i]! / size.largest) : 1);
  /** The width a point is drawn at, in world units. */
  const drawn = (i: number) => (lit && !lit.has(i) ? SIZE.faded : SIZE.lit * growOf(i));
  /** The figures the size key shows: none, a quarter of the largest, and the largest. */
  const sizeSteps = $derived(size?.largest ? [...new Set([0, Math.round(size.largest / 4), size.largest])] : []);

  let host = $state<HTMLDivElement>();
  let tip = $state<{ x: number; y: number; i: number } | null>(null);
  /** The label over the pick, which stays whatever is in front of it. */
  let pickEl = $state<HTMLDivElement>();
  /** The zoom buttons, which no group's name lies under. */
  let buttonsEl = $state<HTMLDivElement>();
  let failed = $state("");
  /** Set once three.js has loaded and the scene is up; the effects below draw into it. */
  let ready = $state(false);
  /** Where each group's name was last put, so it changes sides only when something is in its way. */
  const sides = new Map<string, number>();
  /** The group name labels, by group key. */
  const nameEls: Record<string, HTMLElement> = $state({});
  /** The groups with no lit asset: their names fade like the points. */
  const dimmed = $derived(
    new Set(lit ? groups.filter((g) => !g.members.some((i) => lit.has(i))).map((g) => g.key) : []),
  );
  const largest = $derived(Math.max(1, ...groups.map((g) => g.members.length)));

  /** The room kept free round what the view opens on, in pixels; under it, over the zoom buttons, and over a group for its
   * name. */
  const EDGE = 12;
  const FOOT = 48;
  const NAME = 28;
  /**
   * What the camera looks at and how far away it is when, seen from `towards`, every group and the name over it fills the
   * frame; and how far groups lie over each other from there, as a sum of parts of the smaller one's radius.
   */
  // biome-ignore lint/suspicious/noExplicitAny: see `world`.
  function fit(towards: any, passes: number) {
    const { camera, controls } = world;
    const all = [...ballsOf(place)];
    const target = new THREE.Vector3(...HOME.target);
    if (!all.length) return { target, away: HOME.position[2] as number, over: 0 };
    for (const d of [0, 1, 2] as const) {
      const low = Math.min(...all.map(([, b]) => b.at[d] - b.r));
      const high = Math.max(...all.map(([, b]) => b.at[d] + b.r));
      target.setComponent(d, (low + high) / 2);
    }
    const w = host!.clientWidth;
    const h = host!.clientHeight;
    const eye = camera.clone();
    const lens = Math.tan((camera.fov * Math.PI) / 360);
    /** The box the groups and their names fill, in pixels, seen from `distance`; null from inside one. */
    const seen = (distance: number) => {
      eye.position.copy(target).addScaledVector(towards, distance);
      eye.lookAt(target);
      eye.updateMatrixWorld();
      const box = { left: Infinity, right: -Infinity, top: Infinity, bottom: -Infinity, over: 0 };
      const discs: { x: number; y: number; r: number }[] = [];
      for (const [key, ball] of all) {
        const c = new THREE.Vector3(...ball.at).applyMatrix4(eye.matrixWorldInverse);
        if (-c.z <= ball.r + camera.near) return null;
        const scale = h / 2 / lens / -c.z;
        const disc = { x: c.x * scale, y: -c.y * scale, r: ball.r * scale };
        const side = Math.max(disc.r, (nameEls[key]?.offsetWidth ?? 0) / 2);
        box.left = Math.min(box.left, disc.x - side);
        box.right = Math.max(box.right, disc.x + side);
        box.top = Math.min(box.top, disc.y - disc.r - NAME);
        box.bottom = Math.max(box.bottom, disc.y + disc.r);
        for (const other of discs) {
          const apart = Math.hypot(other.x - disc.x, other.y - disc.y);
          box.over += Math.max(0, other.r + disc.r - apart) / Math.min(other.r, disc.r);
        }
        discs.push(disc);
      }
      return box;
    };
    // The nearest distance it all fits from, found by halving; then the view is moved so what is left over is even,
    // which changes what is near a little, so both are done again.
    let away: number = controls.maxDistance;
    let over = 0;
    for (let pass = 0; pass < passes; pass++) {
      let near = 1;
      away = controls.maxDistance;
      for (let k = 0; k < 20; k++) {
        const middle = (near + away) / 2;
        const box = seen(middle);
        if (box && box.right - box.left <= w - 2 * EDGE && box.bottom - box.top <= h - EDGE - FOOT) away = middle;
        else near = middle;
      }
      const box = seen(away)!;
      over = box.over;
      const unit = (away * lens) / (h / 2);
      const [right, up] = [new THREE.Vector3(), new THREE.Vector3()];
      eye.matrixWorld.extractBasis(right, up, new THREE.Vector3());
      target.addScaledVector(right, ((box.left + box.right) / 2) * unit);
      target.addScaledVector(up, ((EDGE - FOOT - box.top - box.bottom) / 2) * unit);
    }
    return { target, away, over };
  }
  /**
   * The camera where every group, and the name over it, is inside the frame, whatever is chosen. In 3D it stands on the
   * side the groups lie least over each other from.
   */
  export function reset(glide = false) {
    if (!world || !host) return;
    world.flight = null;
    world.own = false;
    sides.clear();
    const { camera, controls } = world;
    let towards = new THREE.Vector3(0, 0, 1);
    if (!flat) {
      let least = Infinity;
      for (const up of [0.18, 0.45])
        for (let k = 0; k < 24; k++) {
          const angle = (k * Math.PI) / 12;
          const from = new THREE.Vector3(Math.sin(angle), up, Math.cos(angle)).normalize();
          const { away, over } = fit(from, 1);
          if (away * (1 + over) < least) {
            least = away * (1 + over);
            towards = from;
          }
        }
    }
    const { target, away } = fit(towards, 4);
    world.whole = away;
    if (glide) return fly(target, towards.multiplyScalar(away));
    controls.target.copy(target);
    camera.position.copy(target).addScaledVector(towards, away);
    controls.update();
  }

  /** The camera in front of what it looks at, as far away as it is: the selection and the zoom stay. */
  export function faceFront() {
    if (!world) return;
    const { camera, controls } = world;
    fly(controls.target.clone(), new THREE.Vector3(0, 0, camera.position.distanceTo(controls.target)));
  }

  // biome-ignore lint/suspicious/noExplicitAny: three.js is loaded on demand, so its namespace is held untyped here.
  let THREE: any;
  // biome-ignore lint/suspicious/noExplicitAny: see above.
  let world: any = null;

  /** Where each asset is drawn at this moment: `place`, or on the way to it. */
  let now = new Float32Array(0);
  /** Counts each change of `now`, for what is worked out from it. */
  let moved = $state(0);
  type Ball = { at: [number, number, number]; r: number };
  /** Each group, by its key, as the ball that holds its points: their middle, and how far out the farthest one's edge is. */
  function ballsOf(where: Float32Array) {
    // A point's drawn size is in pixels at one unit's distance, so its radius in the map's units goes by the lens.
    const radius = (i: number) => 0.233 * SIZE.lit * growOf(i);
    return new Map(
      groups.map((g): [string, Ball] => {
        const at: Ball["at"] = [0, 0, 0];
        for (const i of g.members) for (let d = 0; d < 3; d++) at[d]! += where[i * 3 + d]! / g.members.length;
        const out = (i: number) =>
          Math.hypot(where[i * 3]! - at[0], where[i * 3 + 1]! - at[1], where[i * 3 + 2]! - at[2]);
        return [g.key, { at, r: g.members.reduce((most, i) => Math.max(most, out(i) + radius(i)), 0) }];
      }),
    );
  }
  const balls = $derived.by(() => {
    void moved;
    return ballsOf(now);
  });

  /** A geometry holding the places of these assets; it keeps the list, so a move can rewrite it in place. */
  function placesOf(list: readonly number[]) {
    const at = new Float32Array(list.length * 3);
    list.forEach((i, k) => at.set(now.subarray(i * 3, i * 3 + 3), k * 3));
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(at, 3));
    geometry.userData.list = list;
    return geometry;
  }
  /** Every point, ring and halo put where `now` has its asset, in the geometry it already has. */
  function redraw() {
    if (!world) return;
    for (const marks of [
      world.points,
      world.bright,
      world.focus,
      world.focusHalo,
      ...world.rings,
      world.under,
      world.underHalo,
      world.pulses,
    ]) {
      const list: readonly number[] | undefined = marks.geometry.userData.list;
      if (!list?.length) continue;
      const position = marks.geometry.getAttribute("position");
      list.forEach((i, k) => position.array.set(now.subarray(i * 3, i * 3 + 3), k * 3));
      position.needsUpdate = true;
      marks.geometry.computeBoundingSphere();
    }
  }

  // The marks move to `place` when it changes, each from where it is, so a change made during a move starts there.
  $effect(() => {
    const to = place;
    if (prefersReducedMotion.current || now.length !== to.length) {
      now = Float32Array.from(to);
      moved = untrack(() => moved) + 1;
      redraw();
      return;
    }
    const from = Float32Array.from(now);
    const start = performance.now();
    let frame = requestAnimationFrame(function step(time: number) {
      const t = Math.min(1, (time - start) / 600);
      const ease = t * (2 - t);
      for (let k = 0; k < to.length; k++) now[k] = from[k]! + (to[k]! - from[k]!) * ease;
      moved++;
      redraw();
      if (t < 1) frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  });

  /**
   * The camera moved to look at `target` from `away` beside it, over 0.7 seconds: the direction swings and the distance
   * eases. Under reduced motion it is there at once.
   */
  // biome-ignore lint/suspicious/noExplicitAny: see above.
  function fly(target: any, away: any) {
    const { camera, controls } = world;
    const from = controls.target.clone();
    const began = camera.position.clone().sub(from);
    const swing = new THREE.Quaternion().setFromUnitVectors(began.clone().normalize(), away.clone().normalize());
    const start = performance.now();
    const flight = {};
    world.flight = flight;
    const step = (time: number) => {
      if (world?.flight !== flight) return;
      const t = prefersReducedMotion.current ? 1 : Math.min(1, (time - start) / 700);
      const ease = t * (2 - t);
      controls.target.lerpVectors(from, target, ease);
      camera.position
        .copy(began)
        .applyQuaternion(new THREE.Quaternion().slerp(swing, ease))
        .setLength(began.length() + (away.length() - began.length()) * ease)
        .add(controls.target);
      if (t < 1) requestAnimationFrame(step);
    };
    if (prefersReducedMotion.current) step(start);
    else requestAnimationFrame(step);
  }

  /** The view turned about what it looks at, and moved closer or farther, by the keyboard. */
  function orbit(left: number, up: number, scale: number) {
    const { camera, controls } = world;
    world.flight = null;
    world.own = true;
    const s = new THREE.Spherical().setFromVector3(camera.position.clone().sub(controls.target));
    s.theta -= left * TURN;
    s.phi = Math.min(Math.PI - 0.01, Math.max(0.01, s.phi - up * TURN));
    s.radius = Math.min(controls.maxDistance, Math.max(controls.minDistance, s.radius * scale));
    camera.position.setFromSpherical(s).add(controls.target);
  }
  function onKey(event: KeyboardEvent) {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const { key, shiftKey } = event;
    const sideways = key === "ArrowLeft" ? -1 : key === "ArrowRight" ? 1 : 0;
    const upward = key === "ArrowUp" ? 1 : key === "ArrowDown" ? -1 : 0;
    const zoom = key === "+" || key === "=" ? ZOOM : key === "-" ? 1 / ZOOM : 0;
    if (sideways && !shiftKey && onStep) onStep(sideways);
    else if (!world) return;
    else if (key === "0") faceFront();
    else if (zoom) orbit(0, 0, zoom);
    else if (!flat && (upward || (sideways && shiftKey))) orbit(shiftKey ? sideways : 0, upward, 1);
    else return;
    event.preventDefault();
  }

  /** A CSS colour token resolved to [r, g, b] from 0 to 1 (three.js cannot read light-dark()). */
  const resolved = new Map<string, [number, number, number]>();
  function rgb(token: string): [number, number, number] {
    const hit = resolved.get(token);
    if (hit) return hit;
    const probe = document.createElement("span");
    probe.style.color = token.startsWith("--") ? `var(${token})` : token;
    host!.appendChild(probe);
    const m = getComputedStyle(probe).color.match(/[\d.]+/g) ?? ["128", "128", "128"];
    probe.remove();
    const value: [number, number, number] = [+m[0]! / 255, +m[1]! / 255, +m[2]! / 255];
    resolved.set(token, value);
    return value;
  }

  /** The highlight, mixed toward the background by `mute` (0 is the highlight itself): how a level is drawn. */
  const muted = (mute: number): [number, number, number] => {
    const highlight = rgb("--map-highlight");
    const bg = rgb("--bg");
    return [0, 1, 2].map((d) => highlight[d]! * (1 - mute) + bg[d]! * mute) as [number, number, number];
  };

  $effect(() => {
    if (!host) return;
    let gone = false;
    let frame = 0;
    let resize: ResizeObserver | null = null;
    // The wheel belongs to the map from the first moment, wherever over it: on a group's name or while three.js is
    // still loading as much as on the canvas, so the page behind never scrolls. A wheel over a name is handed on.
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const canvas = world?.renderer.domElement;
      if (canvas && event.target !== canvas) canvas.dispatchEvent(new WheelEvent("wheel", event));
    };
    host.addEventListener("wheel", wheel, { passive: false });
    const element = host;
    (async () => {
      try {
        const [three, { OrbitControls }, { LineSegments2 }, { LineSegmentsGeometry }, { LineMaterial }] =
          await Promise.all([
            import("three"),
            import("three/examples/jsm/controls/OrbitControls.js"),
            import("three/examples/jsm/lines/LineSegments2.js"),
            import("three/examples/jsm/lines/LineSegmentsGeometry.js"),
            import("three/examples/jsm/lines/LineMaterial.js"),
          ]);
        if (gone || !host) return;
        THREE = three;
        // The colours are read from CSS as sRGB and drawn as they are: three.js would otherwise treat them as linear
        // and lighten them, which turned the dark theme's background grey and washed out every faded point.
        THREE.ColorManagement.enabled = false;
        const renderer = new THREE.WebGLRenderer({ antialias: true });
        renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
        renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
        renderer.setSize(host.clientWidth, host.clientHeight);
        host.prepend(renderer.domElement);
        const scene = new THREE.Scene();
        scene.background = new THREE.Color(...rgb("--bg"));
        const camera = new THREE.PerspectiveCamera(50, host.clientWidth / host.clientHeight, 1, 20000);
        camera.position.set(...HOME.position);
        const controls = new OrbitControls(camera, renderer.domElement);
        controls.enableDamping = true;
        controls.zoomToCursor = true;
        controls.minDistance = 15;
        controls.maxDistance = 8000;
        // Once the person has moved the view, a change of the window's size leaves it as it is.
        controls.addEventListener("start", () => (world.own = true));
        // A round dot for each point, and a ring for the marks drawn over it.
        const sprite = (draw: (ctx: CanvasRenderingContext2D) => void) => {
          const canvas = document.createElement("canvas");
          canvas.width = canvas.height = 64;
          draw(canvas.getContext("2d")!);
          return new THREE.CanvasTexture(canvas);
        };
        const dot = sprite((ctx) => {
          ctx.beginPath();
          ctx.arc(32, 32, 28, 0, Math.PI * 2);
          ctx.fillStyle = "#fff";
          ctx.fill();
        });
        const ring = sprite((ctx) => {
          ctx.beginPath();
          ctx.arc(32, 32, 26, 0, Math.PI * 2);
          ctx.lineWidth = 7;
          ctx.strokeStyle = "#fff";
          ctx.stroke();
        });
        const glow = sprite((ctx) => {
          const g = ctx.createRadialGradient(32, 32, 4, 32, 32, 31);
          g.addColorStop(0, "#fff");
          g.addColorStop(1, "rgba(255,255,255,0)");
          ctx.fillStyle = g;
          ctx.fillRect(0, 0, 64, 64);
        });
        // Each point's size is multiplied by its own `grow`, which the stock points shader has no place for.
        // biome-ignore lint/suspicious/noExplicitAny: see above.
        const sized = (material: any) => {
          material.onBeforeCompile = (shader: { vertexShader: string; uniforms: Record<string, unknown> }) => {
            // A point new to the map grows in over `ARRIVE` seconds, a little past its size and back: `born` is when it
            // arrived, on the clock `clock` holds.
            shader.uniforms.clock = clock;
            shader.vertexShader = `attribute float grow;\nattribute float born;\nuniform float clock;\n${shader.vertexShader.replace(
              "gl_PointSize = size;",
              `float age = clamp((clock - born) / ${ARRIVE.toFixed(2)}, 0.0, 1.0) - 1.0;\ngl_PointSize = size * grow * (1.0 + 2.70158 * age * age * age + 1.70158 * age * age);`,
            )}`;
          };
          return material;
        };
        const points = new THREE.Points(
          new THREE.BufferGeometry(),
          sized(
            new THREE.PointsMaterial({
              size: SIZE.faded,
              vertexColors: true,
              map: dot,
              alphaTest: 0.5,
              sizeAttenuation: true,
            }),
          ),
        );
        scene.add(points);
        // The lit points again, larger, over the faded rest.
        const bright = new THREE.Points(
          new THREE.BufferGeometry(),
          sized(
            new THREE.PointsMaterial({
              size: SIZE.lit,
              vertexColors: true,
              map: dot,
              alphaTest: 0.5,
              sizeAttenuation: true,
            }),
          ),
        );
        scene.add(bright);
        // Rings of a fixed size on screen, drawn over everything: the pick, what it is joined to, and the point under
        // the pointer.
        const mark = (size: number, colour: [number, number, number] | string) => {
          const marks = new THREE.Points(
            new THREE.BufferGeometry(),
            new THREE.PointsMaterial({
              size,
              color: new THREE.Color(...(typeof colour === "string" ? rgb(colour) : colour)),
              map: ring,
              alphaTest: 0.5,
              sizeAttenuation: false,
              depthTest: false,
            }),
          );
          marks.renderOrder = 2;
          scene.add(marks);
          return marks;
        };
        // A soft disc of a fixed size on screen, behind the rings and over the points.
        const halo = (size: number, token: string, opacity: number) => {
          const marks = new THREE.Points(
            new THREE.BufferGeometry(),
            new THREE.PointsMaterial({
              size,
              color: new THREE.Color(...rgb(token)),
              map: glow,
              transparent: true,
              opacity,
              sizeAttenuation: false,
              depthTest: false,
              depthWrite: false,
            }),
          );
          marks.renderOrder = 1;
          scene.add(marks);
          return marks;
        };
        const focusHalo = halo(60, "--map-highlight", 0.55);
        const underHalo = halo(40, "--text", 0.3);
        const focus = mark(34, "--map-highlight");
        const rings = LEVEL_STYLES.map((style) => mark(style.ring, muted(style.mute)));
        const under = mark(28, "--text");
        // Rings in a colour per point, over every other mark: what an event has just touched.
        // White, for the material's colour tints each ring's own.
        const pulses = mark(28, [1, 1, 1]);
        pulses.material.vertexColors = true;
        pulses.renderOrder = 3;
        // The lines of each level, strongest drawn last so it stays on top: its own width, colour and dash.
        const levelJoins = LEVEL_STYLES.map((style, k) => {
          const lines = new LineSegments2(
            new LineSegmentsGeometry(),
            new LineMaterial({
              linewidth: style.width,
              vertexColors: true,
              depthTest: false,
              dashed: style.dash,
              dashSize: 4,
              gapSize: 3,
              resolution: new THREE.Vector2(host!.clientWidth, host!.clientHeight),
            }),
          );
          lines.renderOrder = 0.8 - 0.2 * k;
          lines.visible = false;
          scene.add(lines);
          return lines;
        });
        const joins = new LineSegments2(
          new LineSegmentsGeometry(),
          new LineMaterial({
            linewidth: 2.5,
            vertexColors: true,
            depthTest: false,
            resolution: new THREE.Vector2(host.clientWidth, host.clientHeight),
          }),
        );
        joins.renderOrder = 1;
        scene.add(joins);
        world = {
          renderer,
          scene,
          camera,
          controls,
          points,
          bright,
          joins,
          levelJoins,
          focus,
          rings,
          under,
          focusHalo,
          underHalo,
          pulses,
          order: [] as number[],
          flight: null,
        };

        // The point the pointer is on: the one whose drawn disc (plus a few pixels of slack, and at least LEAST_REACH
        // from its middle) holds the pointer, the nearest to the camera first, so a click lands on what is drawn there
        // at any zoom; a faded point must be that much nearer than a lit one.
        const probe = new THREE.Vector3();
        const hit = (clientX: number, clientY: number) => {
          const position = points.geometry.getAttribute("position");
          if (!position) return null;
          const box = renderer.domElement.getBoundingClientRect();
          const x = clientX - box.left;
          const y = clientY - box.top;
          camera.updateMatrixWorld();
          const view = camera.matrixWorldInverse;
          const p = camera.projectionMatrix.elements;
          let best = -1;
          let nearest = Infinity;
          for (let k = 0; k < position.count; k++) {
            probe.fromBufferAttribute(position, k).applyMatrix4(view);
            const depth = -probe.z;
            if (depth < camera.near || depth > camera.far) continue;
            const sx = ((probe.x * p[0]!) / depth + 1) * (box.width / 2);
            const sy = (1 - (probe.y * p[5]!) / depth) * (box.height / 2);
            const faded = lit && !lit.has(world.order[k]);
            const radius = (drawn(world.order[k]) * box.height) / 4 / depth;
            const d = Math.hypot(sx - x, sy - y);
            if (d > Math.max(LEAST_REACH, radius + SLACK)) continue;
            const score = d - radius + (faded ? LEAST_REACH / 2 : 0);
            if (score < nearest) {
              nearest = score;
              best = k;
            }
          }
          return best < 0 ? null : { k: best, i: world.order[best] as number };
        };
        // A group's name lets the pointer through to the map, so a drag can start on it; a click that lands on a name
        // and on no point chooses its group.
        const nameAt = (clientX: number, clientY: number) =>
          groups.find((g) => {
            const el = nameEls[g.key];
            if (!el || el.style.visibility === "hidden") return false;
            const box = el.getBoundingClientRect();
            return clientX >= box.left && clientX <= box.right && clientY >= box.top && clientY <= box.bottom;
          })?.key;
        let down = { x: 0, y: 0 };
        renderer.domElement.addEventListener(
          "pointerdown",
          (e: PointerEvent) => (down = { x: e.clientX, y: e.clientY }),
        );
        renderer.domElement.addEventListener("pointerup", (e: PointerEvent) => {
          if (Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4) return; // a drag, not a click
          const h = hit(e.clientX, e.clientY);
          if (h) onPick?.(h.i);
          else if (onGroup) {
            const key = nameAt(e.clientX, e.clientY);
            if (key) onGroup(key);
          }
        });
        // Hover is worked out once a frame at most: a library of thousands of points is searched on each look.
        let moved: PointerEvent | null = null;
        let hover = 0;
        const look = () => {
          hover = 0;
          const e = moved;
          if (!world || !e || e.buttons) return;
          const h = hit(e.clientX, e.clientY);
          const box = host!.getBoundingClientRect();
          tip = h ? { x: e.clientX - box.left, y: e.clientY - box.top + 12, i: h.i } : null;
          renderer.domElement.style.cursor = h || (onGroup && nameAt(e.clientX, e.clientY)) ? "pointer" : "grab";
          for (const mark of [under, world.underHalo]) {
            mark.geometry.dispose();
            mark.geometry = placesOf(h ? [h.i] : []);
          }
        };
        renderer.domElement.addEventListener("pointermove", (e: PointerEvent) => {
          moved = e;
          hover ||= requestAnimationFrame(look);
        });
        renderer.domElement.addEventListener("pointerleave", () => {
          moved = null;
          tip = null;
          for (const mark of [under, world.underHalo]) {
            mark.geometry.dispose();
            mark.geometry = placesOf([]);
          }
        });
        resize = new ResizeObserver(() => {
          if (!host) return;
          for (const lines of [joins, ...levelJoins])
            lines.material.resolution.set(host.clientWidth, host.clientHeight);
          renderer.setSize(host.clientWidth, host.clientHeight);
          camera.aspect = host.clientWidth / host.clientHeight;
          camera.updateProjectionMatrix();
          if (world.framed && !world.own) reset();
        });
        resize.observe(host);
        const at = new THREE.Vector3();
        const loop = () => {
          controls.update();
          clock.value = performance.now() / 1000;
          renderer.render(scene, camera);
          // Each group's name stays the same size on screen and stands clear of the points: over its group or, where
          // another is in the way, under or beside it. The chosen group and those joined to it are placed first, then
          // the largest; a name that would lie over one already placed, or be cut by the map's edge, is hidden, and
          // names unrelated to a choice are dimmed.
          const w = host!.clientWidth;
          const h = host!.clientHeight;
          type Box = [left: number, top: number, right: number, bottom: number];
          const placed: Box[] = [];
          const apart = (a: Box, b: Box) => a[0] >= b[2] || a[2] <= b[0] || a[1] >= b[3] || a[3] <= b[1];
          if (buttonsEl) placed.push([w - buttonsEl.offsetWidth - 12, h - buttonsEl.offsetHeight - 12, w, h]);
          // The pick's label goes first, so no group name lies over it; it is held inside the view, and hidden only
          // while the pick is behind the camera.
          if (pickEl) {
            if (picked < 0) pickEl.style.visibility = "hidden";
            else {
              at.set(now[picked * 3]!, now[picked * 3 + 1]!, now[picked * 3 + 2]!).project(camera);
              const x = Math.min(
                w - pickEl.offsetWidth / 2 - 4,
                Math.max(pickEl.offsetWidth / 2 + 4, ((at.x + 1) / 2) * w),
              );
              const above = ((1 - at.y) / 2) * h - 30;
              const y = Math.min(h - pickEl.offsetHeight - 4, Math.max(4, above));
              const box: Box = [x - pickEl.offsetWidth / 2, y, x + pickEl.offsetWidth / 2, y + pickEl.offsetHeight];
              pickEl.style.visibility = at.z >= 1 ? "hidden" : "visible";
              pickEl.style.transform = `translate(${box[0]}px, ${box[1]}px)`;
              if (at.z < 1) placed.push(box);
            }
          }
          /** Every grouped point as drawn, in pixels, and the box each group fills; none of what is behind the camera. */
          const dots: { x: number; y: number; r: number }[] = [];
          const extents = new Map<string, Box>();
          const lens = Math.tan((camera.fov * Math.PI) / 360);
          camera.updateMatrixWorld();
          for (const g of groups) {
            const extent: Box = [w, h, 0, 0];
            for (const i of g.members) {
              at.set(now[i * 3]!, now[i * 3 + 1]!, now[i * 3 + 2]!).applyMatrix4(camera.matrixWorldInverse);
              if (-at.z <= camera.near) continue;
              const scale = h / 2 / lens / -at.z;
              const dot = { x: w / 2 + at.x * scale, y: h / 2 - at.y * scale, r: (drawn(i) * h) / 4 / -at.z };
              dots.push(dot);
              extent[0] = Math.max(0, Math.min(extent[0], dot.x - dot.r));
              extent[1] = Math.max(0, Math.min(extent[1], dot.y - dot.r));
              extent[2] = Math.min(w, Math.max(extent[2], dot.x + dot.r));
              extent[3] = Math.min(h, Math.max(extent[3], dot.y + dot.r));
            }
            if (extent[0] < extent[2] && extent[1] < extent[3]) extents.set(g.key, extent);
          }
          const clear = (box: Box) =>
            dots.every((d) => d.x + d.r <= box[0] || d.x - d.r >= box[2] || d.y + d.r <= box[1] || d.y - d.r >= box[3]);
          const first = (g: Group) => (g.key === selected ? 0 : related.includes(g.key) ? 1 : 2);
          for (const g of [...groups].sort((a, b) => first(a) - first(b))) {
            const el = nameEls[g.key];
            if (!el) continue;
            const extent = extents.get(g.key);
            const wide = el.offsetWidth;
            const tall = el.offsetHeight;
            let box: Box | undefined;
            if (extent) {
              // Over it, under it, right and left of it, and on its middle, which is all there is close up.
              const middle = (extent[1] + extent[3] - tall) / 2;
              const x = Math.min(Math.max((extent[0] + extent[2] - wide) / 2, 4), Math.max(4, w - wide - 4));
              const spots: Box[] = (
                [
                  [x, Math.max(4, extent[1] - tall - 4)],
                  [x, extent[3] + 4],
                  [extent[2] + 6, middle],
                  [extent[0] - wide - 6, middle],
                  [x, middle],
                ] as const
              ).map(([left, top]) => [left, top, left + wide, top + tall]);
              const free = (b: Box) =>
                b[0] >= 0 && b[1] >= 0 && b[2] <= w && b[3] <= h && placed.every((other) => apart(b, other));
              const last = sides.get(g.key) ?? 0;
              const order = [last, ...spots.keys()];
              const side =
                order.find((k) => free(spots[k]!) && clear(spots[k]!)) ??
                [...spots.keys()].find((k) => free(spots[k]!)) ??
                (first(g) === 0 ? 0 : -1);
              if (side >= 0) sides.set(g.key, side);
              box = spots[side];
            }
            el.style.visibility = box ? "visible" : "hidden";
            el.style.opacity = dimmed.has(g.key) ? "0.3" : selected && first(g) === 2 ? "0.45" : "1";
            if (!box) continue;
            el.style.transform = `translate(${box[0]}px, ${box[1]}px)`;
            placed.push(box);
          }
          frame = requestAnimationFrame(loop);
        };
        loop();
        ready = true;
      } catch (cause) {
        failed = (cause as Error).message;
      }
    })();
    return () => {
      gone = true;
      element.removeEventListener("wheel", wheel);
      cancelAnimationFrame(frame);
      resize?.disconnect();
      if (world) {
        world.controls.dispose();
        world.renderer.dispose();
        world.renderer.domElement.remove();
      }
      world = null;
      ready = false;
    };
  });

  // The points: every asset in scope, in its view colour, the unlit ones faded toward the background.
  $effect(() => {
    if (!ready || !world) return;
    const order = scope.filter((i) => o.group[i]! >= 0);
    const bg = rgb("--bg");
    const colour = new Float32Array(order.length * 3);
    const shining: number[] = [];
    order.forEach((i, k) => {
      const c = rgb(colourOf(i));
      const faded = lit && !lit.has(i);
      if (lit && !faded) shining.push(i);
      const f = faded ? 0.8 : 0;
      for (let d = 0; d < 3; d++) colour[k * 3 + d] = c[d]! * (1 - f) + bg[d]! * f;
    });
    const grow = (list: number[]) => new THREE.BufferAttribute(Float32Array.from(list, growOf), 1);
    // An asset added to a map that is already drawn (a replay reaching its first use) arrives now; the map's first
    // points, and every point with reduced motion, are simply there.
    const moment = performance.now() / 1000;
    const shown = new Set(order);
    for (const i of arrived.keys()) if (!shown.has(i)) arrived.delete(i);
    for (const i of order)
      if (!arrived.has(i)) arrived.set(i, world.order.length && !prefersReducedMotion.current ? moment : -1e6);
    const born = (list: number[]) =>
      new THREE.BufferAttribute(
        Float32Array.from(list, (i) => arrived.get(i)!),
        1,
      );
    const glow = placesOf(shining);
    glow.setAttribute("grow", grow(shining));
    glow.setAttribute("born", born(shining));
    glow.setAttribute(
      "color",
      new THREE.BufferAttribute(Float32Array.from(shining.flatMap((i) => rgb(colourOf(i)))), 3),
    );
    world.bright.geometry.dispose();
    world.bright.geometry = glow;
    const geometry = placesOf(order);
    // A faded point is drawn at the plain size: only what is shown carries a figure.
    geometry.setAttribute(
      "grow",
      new THREE.BufferAttribute(
        Float32Array.from(order, (i) => (lit && !lit.has(i) ? 1 : growOf(i))),
        1,
      ),
    );
    geometry.setAttribute("born", born(order));
    geometry.setAttribute("color", new THREE.BufferAttribute(colour, 3));
    world.points.geometry.dispose();
    world.points.geometry = geometry;
    world.order = order;
  });

  // The map opens with all of it in view, and goes back to that when it is drawn, gathered or scoped another way.
  $effect(() => {
    if (!ready || !world) return;
    void place;
    void groups;
    untrack(() => {
      if (!world.framed || (picked < 0 && !selected)) reset(!!world.framed);
      world.framed = true;
    });
  });

  // The lines between groups, in the highlight colour, fainter for lighter weights; and, from a pick, the lines of
  // each level, each in its own width and colour. They are redrawn as the marks move.
  $effect(() => {
    if (!ready || !world) return;
    void moved;
    const end = (at: number | string) =>
      typeof at === "number" ? now.subarray(at * 3, at * 3 + 3) : balls.get(at)?.at;
    const highlight = rgb("--map-highlight");
    const bg = rgb("--bg");
    const draw = (
      object: { visible: boolean; geometry: any; computeLineDistances: () => void },
      list: typeof lines,
      colourOf: (l: (typeof lines)[number]) => ArrayLike<number>,
    ) => {
      object.visible = list.length > 0;
      if (!list.length) return;
      const place: number[] = [];
      const colour: number[] = [];
      for (const l of list) {
        const from = end(l.from);
        const to = end(l.to);
        if (!from || !to) continue;
        place.push(from[0]!, from[1]!, from[2]!, to[0]!, to[1]!, to[2]!);
        for (let k = 0; k < 2; k++) colour.push(...Array.from(colourOf(l)));
      }
      object.visible = place.length > 0;
      if (!place.length) return;
      object.geometry.setPositions(place);
      object.geometry.setColors(colour);
      object.computeLineDistances();
    };
    draw(
      world.joins,
      lines.filter((l) => !l.level),
      (l) => {
        const f = 0.6 * (1 - l.weight);
        return [0, 1, 2].map((d) => highlight[d]! * (1 - f) + bg[d]! * f);
      },
    );
    LEVEL_STYLES.forEach((style, k) =>
      draw(
        world.levelJoins[k],
        lines.filter((l) => l.level === style.level),
        () => muted(style.mute),
      ),
    );
  });

  // What an event has just touched is ringed, each in its kind's colour.
  $effect(() => {
    if (!ready || !world) return;
    const shown = emphasis.filter((e) => o.group[e.i]! >= 0);
    const geometry = placesOf(shown.map((e) => e.i));
    geometry.setAttribute("color", new THREE.BufferAttribute(Float32Array.from(shown.flatMap((e) => rgb(e.token))), 3));
    world.pulses.geometry.dispose();
    world.pulses.geometry = geometry;
  });

  // A pick is ringed, and so is what it is joined to, a ring of a size and colour for each level; the group chosen is
  // told by the fade and the lines alone.
  $effect(() => {
    if (!ready || !world) return;
    for (const mark of [world.focus, world.focusHalo]) {
      mark.geometry.dispose();
      mark.geometry = placesOf(picked >= 0 ? [picked] : []);
    }
    LEVEL_STYLES.forEach((_, k) => {
      world.rings[k].geometry.dispose();
      world.rings[k].geometry = placesOf(picked >= 0 ? levels[k]!.filter((i) => o.group[i]! >= 0) : []);
    });
  });

  // Flattened, the view faces the plane and a drag moves it, as it cannot be turned; and nothing glides under reduced
  // motion.
  $effect(() => {
    if (!ready || !world) return;
    world.controls.enableRotate = !flat;
    world.controls.mouseButtons.LEFT = flat ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE;
    world.controls.enableDamping = !prefersReducedMotion.current;
  });

  // A pick turns the view to it: an asset close up, a group so it fills the view. A change of depth follows it.
  $effect(() => {
    if (!ready || !world) return;
    const group = groups.find((g) => g.key === selected);
    if (picked < 0 && !group) return;
    const at = (i: number) => new THREE.Vector3(...place.subarray(i * 3, i * 3 + 3));
    const target = picked >= 0 ? at(picked) : new THREE.Vector3();
    if (picked < 0) for (const i of group!.members) target.addScaledVector(at(i), 1 / group!.members.length);
    // A pick is framed from 170 units away, or from as far as its first two levels need to stay in view.
    const reachOut = untrack(() =>
      Math.max(0, ...levels.slice(0, 2).flatMap((list) => list.map((i) => target.distanceTo(at(i))))),
    );
    const { camera, controls } = world;
    const away = (flat ? new THREE.Vector3(0, 0, 1) : camera.position.clone().sub(controls.target)).setLength(
      picked >= 0
        ? Math.min(
            Math.max(170, 2 * (world.whole ?? 200)),
            Math.max(170, (1.2 * reachOut) / Math.tan((camera.fov * Math.PI) / 360)),
          )
        : Math.max(170, 40 * Math.cbrt(group!.members.length)),
    );
    world.own = true;
    untrack(() => fly(target, away));
  });
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
<div
  class="stage-3d"
  bind:this={host}
  role="group"
  aria-label={`${label}${onStep ? " The left and right arrow keys step to the previous or next asset." : ""}${flat ? "" : " The up and down arrow keys, and Shift with left and right, turn the view."} Plus and minus zoom, and 0 faces the front.`}
  tabindex="0"
  onkeydown={onKey}
>
  {#if failed}<Notice tone="warn" title="This drawing could not start">
      <p>It needs WebGL, which this window does not have. Choose another drawing.</p>
      <TechnicalDetails text={failed} />
    </Notice>{/if}
  {#snippet name(g: Group)}{g.label}{#if groupFigure(g)}<span>{groupFigure(g)}</span>{/if}{/snippet}
  {#each failed ? [] : groups as g (g.key)}
    {#if onGroup}<button
        class="group-name"
        class:chosen={selected === g.key}
        bind:this={nameEls[g.key]}
        onclick={() => onGroup(g.key)}>{@render name(g)}</button
      >{:else}<span class="group-name" bind:this={nameEls[g.key]}>{@render name(g)}</span>{/if}
  {/each}
  {#if !failed}<div class="view-buttons" bind:this={buttonsEl}>
      <button title="Zoom out (−)" aria-label="Zoom out" onclick={() => world && orbit(0, 0, 1 / ZOOM)}
        ><Icon name="minus" /></button
      >
      <button title="Zoom in (+)" aria-label="Zoom in" onclick={() => world && orbit(0, 0, ZOOM)}
        ><Icon name="plus" /></button
      >
      <button class="reset" title="The view back to where the map opens" onclick={() => reset()}>Reset view</button>
    </div>{/if}
  {#snippet named(i: number)}<span class="ref" title={o.ref[i]}>{o.title[i]}</span>{#if describe?.(i)}<span
        class="value">{` · ${describe(i)}`}</span
      >{/if}{/snippet}
  {#if picked >= 0}<div class="pick-label" bind:this={pickEl}>{@render named(picked)}</div>{/if}
  {#if tip}<div
      class="tip"
      style={`${tip.y > host!.clientHeight - 40 ? `bottom:${host!.clientHeight - tip.y + 24}px` : `top:${tip.y}px`};${tip.x < host!.clientWidth / 2 ? `left:${tip.x + 12}px` : `right:${host!.clientWidth - tip.x + 12}px`}`}
    >
      {@render named(tip.i)}
    </div>{/if}
</div>
{#if !failed && (sizeSteps.length || legend)}<div class="stage-key">
    {#if sizeSteps.length}<div class="size-key">
        Size: {size!.label}
        <ol>
          {#each sizeSteps as step}<li>
              <i
                style={`inline-size:${7 * grown(step / size!.largest)}px;block-size:${7 * grown(step / size!.largest)}px`}
              ></i>{step.toLocaleString()}
            </li>{/each}
        </ol>
      </div>{/if}
    {@render legend?.()}
  </div>{/if}

<style>
  .stage-3d {
    position: relative;
    inline-size: 100%;
    /* All the height the page's column gives the drawing, but for the key under it. */
    flex: 1;
    min-block-size: 240px;
    overflow: hidden;
    background: var(--bg);
    cursor: grab;
  }
  .stage-3d:focus-visible {
    outline: 2px solid var(--map-highlight);
    outline-offset: -2px;
  }
  .stage-key,
  .size-key,
  .size-key ol,
  .size-key li {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--space-1) var(--space-4);
    margin: 0;
    padding: 0;
    list-style: none;
  }
  /* The size, the colours and what else the key has run on in one row. */
  .stage-key > :global(ul) {
    display: contents;
  }
  .stage-key {
    padding: var(--space-2) var(--space-3);
    border-block-start: 1px solid var(--border);
    color: var(--muted);
    font-size: var(--text-s);
  }
  .size-key,
  .size-key ol {
    gap: var(--space-3);
  }
  .size-key li {
    gap: var(--space-1);
  }
  .size-key i {
    flex: none;
    border-radius: 50%;
    background: var(--muted);
  }
  /* Zoom and reset are one joined group in the map's other bottom corner. */
  .view-buttons {
    position: absolute;
    inset-block-end: var(--space-2);
    inset-inline-end: var(--space-2);
    z-index: 2;
    display: flex;
  }
  .view-buttons button {
    display: grid;
    place-items: center;
    inline-size: var(--control-height-small);
    block-size: var(--control-height-small);
    min-block-size: var(--control-height-small);
    padding: 0;
    font: inherit;
    font-size: var(--text-s);
    color: var(--text);
    background: var(--surface);
    border: 1px solid var(--border-strong);
    border-radius: 0;
    cursor: pointer;
  }
  .view-buttons button + button {
    margin-inline-start: -1px;
  }
  .view-buttons button:first-child {
    border-start-start-radius: var(--radius-xs);
    border-end-start-radius: var(--radius-xs);
  }
  .view-buttons .reset {
    inline-size: auto;
    padding: 0 var(--space-3);
    border-start-end-radius: var(--radius-xs);
    border-end-end-radius: var(--radius-xs);
  }
  .view-buttons button:hover {
    background: var(--surface-2);
  }
  .view-buttons button:focus-visible {
    z-index: 1;
    box-shadow: var(--focus-halo);
  }
  .pick-label {
    position: absolute;
    inset-block-start: 0;
    inset-inline-start: 0;
    z-index: 2;
    max-inline-size: calc(100% - 16px);
    padding: var(--space-1) var(--space-3);
    font-size: var(--text-s);
    font-weight: var(--weight-strong);
    color: var(--text);
    background: var(--surface);
    border: 2px solid var(--map-highlight);
    border-radius: var(--radius-small);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    pointer-events: none;
    will-change: transform;
  }
  /* A long title is cut, so its label hides no more of the map than it has to; the panel has the whole of it. */
  .ref {
    display: inline-block;
    max-inline-size: 20rem;
    overflow: hidden;
    text-overflow: ellipsis;
    vertical-align: bottom;
  }
  .value {
    font-weight: normal;
    color: var(--muted);
  }
  /* A group's name is plain text over its points, haloed in the background colour so it reads without a box that
     would hide them. The pointer passes through it to the map; the keyboard still reaches it. */
  .group-name {
    position: absolute;
    inset-block-start: 0;
    inset-inline-start: 0;
    display: flex;
    gap: var(--space-1);
    align-items: center;
    min-block-size: var(--space-5);
    padding: 0 2px;
    font: inherit;
    font-size: var(--text-xs);
    font-weight: var(--weight-strong);
    line-height: var(--leading-tight);
    white-space: nowrap;
    color: var(--text);
    background: none;
    border: 0;
    border-radius: var(--radius-xs);
    -webkit-text-stroke: 3px var(--bg);
    paint-order: stroke fill;
    font-variant-numeric: tabular-nums;
    pointer-events: none;
    will-change: transform;
    transition: opacity 0.2s;
  }
  /* A name fades in when its group first has something to show. */
  @media (prefers-reduced-motion: no-preference) {
    .group-name > :global(*) {
      animation: name-in 0.45s ease-out;
    }
  }
  @keyframes name-in {
    from {
      opacity: 0;
    }
  }
  .group-name span {
    font-weight: normal;
    color: var(--muted);
  }
  .group-name.chosen {
    text-decoration: underline;
    text-decoration-color: var(--map-highlight);
    text-decoration-thickness: 2px;
    text-underline-offset: 3px;
  }
  .group-name:focus-visible {
    outline: 2px solid var(--map-highlight);
    outline-offset: 1px;
  }
  .tip {
    position: absolute;
    pointer-events: none;
    max-inline-size: 60%;
    padding: 2px var(--space-2);
    font-size: var(--text-s);
    color: var(--text);
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: var(--radius-xs);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
</style>
