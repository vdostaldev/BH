/**
 * Gas clouds, photon mode and free fall: everything the user can try out on the
 * hole. Decides what happens, without touching the page or the GPU. Gestures come
 * in through onTap and onDrag, and `step` hands the renderer what it has to draw.
 */
import { orbitCamera, type Camera, type Pose } from './core/camera';
import { fallExposure, fallPose, type Look } from './core/fallCamera';
import type { Settings } from './core/settings';
import { MOST_CLOUDS, advanceCloud, dropCloud, pick, type Cloud } from './physics/cloud';
import { fallAt, hovering, type Motion } from './physics/fall';
import { launchFan, summarise, type Photon } from './physics/photons';
import { radiusAt } from './physics/kerr';
import type { Vec3 } from './physics/schwarzschild';

/** CSS pixels from the top left corner of the canvas. */
export interface Point {
  x: number;
  y: number;
}

export type DragPhase = 'start' | 'move' | 'end' | 'cancel';

export interface Fan {
  photons: readonly Photon[];
  /** Of the plane that holds all paths. */
  normal: Vec3;
  /** Since it was fired, in rs/c. Nothing beyond it is drawn. */
  time: number;
  opacity: number;
  /** Of the hole, which decides how large the horizon is. */
  spin: number;
}

/** What the renderer needs to know, besides the settings. */
export interface ExperimentsFrame {
  pose: Pose;
  /** Of the camera, along the radius. */
  motion: Motion;
  /** Factor for the exposure: 1, and 0 at the end of a fall. */
  brightness: number;
  /** How far the gas moves on in this frame, in rs/c. */
  gasTime: number;
  clouds: readonly Cloud[];
  fan: Fan | null;
  /** Of the canvas, in CSS pixels. Decides how thick lines are. */
  width: number;
}

export interface StepInput {
  /** Since the last frame. */
  seconds: number;
  /** Where the camera would be without a fall. */
  orbit: Pose;
  /** Of the canvas, in CSS pixels. */
  width: number;
  height: number;
  settings: Settings;
}

const RAYS = 25;
/** A drag shorter than this is a slip of the finger. In CSS pixels. */
const SHORTEST_DRAG = 12;
/** Speed of light when the gas stands still, in rs/c per second. Otherwise light keeps the time of the gas. */
const LIGHT_SPEED = 4;
/** In seconds, after the last ray has arrived or left. */
const FAN_STAYS = 4;
const FAN_FADES = 1.5;
/** How long a message stays, in seconds. */
const NOTICE_STAYS = 6;

interface FiredFan {
  photons: Photon[];
  normal: Vec3;
  spin: number;
  /** When each ray has reached the horizon or has left the scene. */
  arrivals: number[];
  time: number;
  /** In seconds, since the last arrival. */
  done: number;
}

export class Experiments {
  private photonModeOn = false;
  private input: StepInput | null = null;
  private clouds: Cloud[] = [];
  private fan: FiredFan | null = null;
  private aim: { photons: [Photon]; normal: Vec3 } | null = null;
  private notice: { text: string; left: number } | null = null;
  private fall: { start: Pose; seconds: number; look: Look; drag: Look } | null = null;
  private current: { pose: Pose; motion: Motion } | null = null;

  get photonMode(): boolean {
    return this.photonModeOn;
  }

  set photonMode(on: boolean) {
    this.photonModeOn = on;
    this.aim = null;
    this.notice = null;
  }

  /** From the start of a fall until the reset, also while the picture is black. */
  get falling(): boolean {
    return this.fall !== null;
  }

  startFall(): void {
    if (this.fall || !this.input) return;
    if (this.input.settings.spin > 0) {
      this.say('Free fall works only without spin. Set Spin to 0 first.');
      return;
    }
    this.fan = null;
    this.aim = null;
    this.fall = { start: this.input.orbit, seconds: 0, look: { right: 0, up: 0 }, drag: { right: 0, up: 0 } };
  }

  /** Back to the orbit camera. */
  resetView(): void {
    this.fall = null;
  }

  /** Drops a cloud onto the gas that is seen there. False if there is none. */
  onTap(x: number, y: number): boolean {
    if (!this.input || !this.current) return false;
    const { width, height, settings } = this.input;
    const { pose, motion } = this.current;
    const [ndcX, ndcY] = this.toNdc({ x, y });
    const hit = pick(pose, width / height, ndcX, ndcY, settings.diskOuterRadius, motion, settings.spin);
    if (!hit) return false;
    this.clouds.push(dropCloud(radiusAt(hit, settings.spin), Math.atan2(hit[0], hit[2]), { spin: settings.spin }));
    if (this.clouds.length > MOST_CLOUDS) this.clouds.shift();
    return true;
  }

  /**
   * One finger or the mouse moved from `start` to `end`. False means that the drag
   * is free for turning the camera. During a fall it turns the view instead.
   */
  onDrag(start: Point, end: Point, phase: DragPhase): boolean {
    if (!this.input || !this.current) return false;
    if (this.fall) {
      this.turnView(start, end, phase);
      return true;
    }
    if (!this.photonModeOn) return false;
    this.aim = null;
    if (phase === 'cancel' || Math.hypot(end.x - start.x, end.y - start.y) < SHORTEST_DRAG) return true;
    const camera = this.camera();
    const from = onFacingPlane(camera, this.toNdc(start));
    const to = onFacingPlane(camera, this.toNdc(end));
    if (!from || !to) return true;
    if (phase !== 'end') {
      // Shown like a ray that has already arrived
      const path = new Float32Array([...from, 0, ...to, 0]);
      this.aim = { photons: [{ path, fate: 'escaped', bending: 0 }], normal: camera.position };
      return true;
    }
    const direction = to.map((v, i) => v - from[i]!) as Vec3;
    const normal = camera.position;
    const { spin } = this.input.settings;
    const photons = launchFan(from, direction, normal, RAYS, spin);
    const refused = photons.length === 0;
    this.notice = null;
    if (refused) this.say('No light gets out of there. Start the drag outside the hole.');
    const scene = Math.max(this.current.pose.distance, 1.2 * Math.hypot(...from));
    this.fan = refused
      ? null
      : { photons, normal, spin, arrivals: photons.map((photon) => arrival(photon, scene)), time: 0, done: 0 };
    return true;
  }

  /** Once per frame, before drawing. */
  step(input: StepInput): ExperimentsFrame {
    const { seconds, orbit, settings } = input;
    this.input = input;
    if (settings.spin > 0) this.fall = null;
    if (this.notice && (this.notice.left -= seconds) <= 0) this.notice = null;
    let gasTime = seconds * settings.flowSpeed;
    let pose = orbit;
    let motion = hovering(orbit.distance);
    let brightness = 1;
    if (this.fall) {
      this.fall.seconds += seconds;
      const { start, look, drag } = this.fall;
      const state = fallAt(start.distance, this.fall.seconds);
      pose = fallPose(start, state, { right: look.right + drag.right, up: look.up + drag.up });
      motion = state.motion;
      brightness = fallExposure(start.distance, state, settings.beaming);
      // One clock for everything: the gas slows down on screen together with the fall
      gasTime += state.boosted * (seconds * state.rate - gasTime);
    }
    this.current = { pose, motion };

    if (gasTime > 0) for (const cloud of this.clouds) advanceCloud(cloud, gasTime, settings.spin);
    this.clouds = this.clouds.filter((cloud) => cloud.left > 0);
    this.advanceFan(seconds, settings.flowSpeed || LIGHT_SPEED);
    return { pose, motion, brightness, gasTime, clouds: this.clouds, fan: this.visibleFan(), width: input.width };
  }

  /** Short lines for the readout, or null if there is nothing to say. */
  status(): string[] | null {
    if (this.fall) {
      const { r, motion, properTimeLeft } = fallAt(this.fall.start.distance, this.fall.seconds);
      const inside = r < 1;
      return [
        `r      ${r.toFixed(2)} rs${inside ? ', inside the horizon' : ''}`,
        `left   ${properTimeLeft.toFixed(2)} rs/c`,
        `speed  ${(motion.infall / motion.energy).toFixed(3)} c${inside ? ', nothing can hover here' : ''}`,
      ];
    }
    if (this.notice) return [this.notice.text];
    if (!this.fan) return null;
    const { photons, arrivals, time } = this.fan;
    const { captured, escaped, largestBending } = summarise(photons.filter((_, i) => arrivals[i]! <= time));
    if (captured + escaped === 0) return [`${photons.length} rays on their way`];
    const bending = `, largest bending ${((largestBending * 180) / Math.PI).toFixed(0)}°`;
    return [`${captured} fell in, ${escaped} escaped${escaped ? bending : ''}`];
  }

  private say(text: string): void {
    this.notice = { text, left: NOTICE_STAYS };
  }

  private advanceFan(seconds: number, lightSpeed: number): void {
    const { fan } = this;
    if (!fan) return;
    fan.time += seconds * lightSpeed;
    if (fan.time < Math.max(...fan.arrivals)) return;
    fan.done += seconds;
    if (fan.done > FAN_STAYS + FAN_FADES) this.fan = null;
  }

  private visibleFan(): Fan | null {
    if (this.aim) return { ...this.aim, time: 1, opacity: 1, spin: this.input!.settings.spin };
    if (!this.fan) return null;
    const { photons, normal, spin, time, done } = this.fan;
    return { photons, normal, spin, time, opacity: Math.min(1, (FAN_STAYS + FAN_FADES - done) / FAN_FADES) };
  }

  /** The picture follows the finger. */
  private turnView(start: Point, end: Point, phase: DragPhase): void {
    const { look } = this.fall!;
    const perPixel = this.current!.pose.fieldOfView / Math.min(this.input!.width, this.input!.height);
    const drag = { right: (start.x - end.x) * perPixel, up: (end.y - start.y) * perPixel };
    if (phase === 'end') {
      look.right += drag.right;
      look.up += drag.up;
    }
    this.fall!.drag = phase === 'end' || phase === 'cancel' ? { right: 0, up: 0 } : drag;
  }

  private camera(): Camera {
    return orbitCamera(this.current!.pose, this.input!.width / this.input!.height);
  }

  private toNdc({ x, y }: Point): [number, number] {
    return [(2 * x) / this.input!.width - 1, 1 - (2 * y) / this.input!.height];
  }
}

/**
 * Point under a finger in the plane through the hole that faces the camera. Fans lie
 * in this plane and not in that of the disk, because only here the paths are seen in
 * their true shape. In the disk, which is seen from low above, orbits would be
 * squeezed to a third of their height and the rays would not follow the finger.
 */
function onFacingPlane({ position, forward, right, up, tanHalf }: Camera, [x, y]: [number, number]): Vec3 | null {
  const towards = forward.map((v, i) => v + x * tanHalf[0] * right[i]! + y * tanHalf[1] * up[i]!);
  const approach = towards.reduce((sum, v, i) => sum - v * position[i]!, 0);
  if (approach <= 0) return null;
  const distance = position.reduce((sum, v) => sum + v * v, 0) / approach;
  return position.map((v, i) => v + distance * towards[i]!) as Vec3;
}

/** Time at which a ray ends at the horizon, or for the last time passes the radius of the scene. */
function arrival({ path }: Photon, scene: number): number {
  let i = path.length - 4;
  while (i > 4 && Math.hypot(path[i - 4]!, path[i - 3]!, path[i - 2]!) > scene) i -= 4;
  return path[i + 3]!;
}
