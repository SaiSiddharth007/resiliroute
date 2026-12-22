import {
  Navigation, Bus, Siren, TriangleExclamationPoint, Mountain, CloudRain, MapPin, LocateFixed, Truck, Clock,
  WifiOff, Radio, ShieldCheck, Layers, ArrowRight, ArrowUp, ArrowLeft, CornerUpLeft, CornerUpRight, Volume2, VolumeX,
  X, Crosshair, Search, Activity, Gauge, Fuel, WavesHorizontal, Construction, CarFront, Megaphone, Share2, Phone,
  CircleCheck, Info, ChevronRight, ChevronDown, Timer, Flag, Droplets, CloudFog, Moon, Sun, Radar, TrendingUp,
  Calendar, GitBranch, Zap, Compass, Users, Package, HeartPulse, Route, ArrowUpDown, Play, Pause, RotateCcw,
  Download, Wifi, Bell, BellRing, Settings2, Plus, Minus, Hourglass, CalendarClock, Leaf, ExternalLink, Copy, Check,
  OctagonX, MessageSquareWarning, ArrowUpRight, ArrowUpLeft, Undo2, Menu, Waypoints, Network, Earth, Thermometer, Merge, CircleDot,
} from 'lucide';

const ICONS = {
  nav: Navigation, bus: Bus, siren: Siren, alert: TriangleExclamationPoint, mountain: Mountain, rain: CloudRain, pin: MapPin,
  locate: LocateFixed, truck: Truck, clock: Clock, offline: WifiOff, radio: Radio, shield: ShieldCheck,
  layers: Layers, right: ArrowRight, up: ArrowUp, left: ArrowLeft, turnLeft: CornerUpLeft, turnRight: CornerUpRight,
  volume: Volume2, mute: VolumeX, x: X, crosshair: Crosshair, search: Search, activity: Activity, gauge: Gauge,
  fuel: Fuel, flood: WavesHorizontal, roadwork: Construction, car: CarFront, megaphone: Megaphone, share: Share2,
  phone: Phone, ok: CircleCheck, info: Info, chevronRight: ChevronRight, chevronDown: ChevronDown, timer: Timer,
  flag: Flag, drops: Droplets, fog: CloudFog, moon: Moon, sun: Sun, radar: Radar, trend: TrendingUp, calendar: Calendar,
  branch: GitBranch, zap: Zap, compass: Compass, users: Users, package: Package, pulse: HeartPulse, route: Route,
  swap: ArrowUpDown, play: Play, pause: Pause, reset: RotateCcw, download: Download, wifi: Wifi, bell: Bell,
  bellRing: BellRing, settings: Settings2, plus: Plus, minus: Minus, hourglass: Hourglass, calClock: CalendarClock,
  leaf: Leaf, ext: ExternalLink, copy: Copy, check: Check, blocked: OctagonX, report: MessageSquareWarning,
  slightRight: ArrowUpRight, slightLeft: ArrowUpLeft, uturn: Undo2, menu: Menu, waypoints: Waypoints, network: Network,
  earth: Earth, temp: Thermometer, merge: Merge, dot: CircleDot,
  bridge: [['path', { d: 'M3 7h18' }], ['path', { d: 'M3 11h18' }], ['path', { d: 'M8 7v4' }], ['path', { d: 'M12 7v4' }], ['path', { d: 'M16 7v4' }], ['path', { d: 'M5 11v8' }], ['path', { d: 'M19 11v8' }], ['path', { d: 'M5 19a7 6 0 0 1 14 0' }]],
};

function render(node) {
  return node.map(([tag, attrs, children]) => {
    const a = Object.entries(attrs || {}).map(([k, v]) => `${k}="${v}"`).join(' ');
    return `<${tag} ${a}>${children ? render(children) : ''}</${tag}>`;
  }).join('');
}

const cache = new Map();
/** SVG markup for an icon name. */
export function icon(name, cls = '') {
  const key = name + '|' + cls;
  if (cache.has(key)) return cache.get(key);
  const node = ICONS[name] || ICONS.dot;
  const svg = `<svg class="icon ${cls}" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${render(node)}</svg>`;
  cache.set(key, svg);
  return svg;
}

export const REPORT_ICON = { blocked: 'blocked', landslide: 'mountain', flood: 'flood', bridge: 'bridge', accident: 'car', traffic: 'activity', fog: 'fog', roadwork: 'roadwork', clear: 'ok' };

export function maneuverIcon(type, mod) {
  if (type === 'arrive') return 'flag';
  if (type === 'roundabout' || type === 'rotary' || type === 'exit roundabout') return 'reset';
  if (mod === 'uturn') return 'uturn';
  if (mod === 'sharp left' || mod === 'left') return 'turnLeft';
  if (mod === 'sharp right' || mod === 'right') return 'turnRight';
  if (mod === 'slight left') return 'slightLeft';
  if (mod === 'slight right') return 'slightRight';
  return 'up';
}

export const LOGO = `<svg class="brand-mark" viewBox="0 0 32 32" fill="none" aria-hidden="true"><rect width="32" height="32" rx="9" fill="#1e3a2c"/><path d="M8 23.5c3.2 0 4.1-3.6 6.3-6.6 2.2-3 4.6-2.4 6.2-4.8 1-1.5 1.3-3 1.3-4.1" stroke="#e05d3c" stroke-width="2.6" stroke-linecap="round"/><path d="M6.5 17.5c2.5-.4 4.1-2.2 5.3-4.4" stroke="#8fbf9f" stroke-width="1.6" stroke-linecap="round" stroke-dasharray="1.5 2.6"/><circle cx="8" cy="23.5" r="2.6" fill="#f5f4ee"/><circle cx="21.8" cy="8" r="2.6" fill="#f5f4ee" stroke="#e05d3c" stroke-width="1.6"/></svg>`;
