// Everything the guide says. Each entry is recorded once by scripts/build-voice.mjs and shipped as a
// clip; the same text is the fallback for the device's own voice if a clip cannot be played.
// Tone: warm and personal while driving; plain and unmistakable in an emergency.

const DIGITS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine'];
const TEENS = ['ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const small = (n) => (n < 10 ? DIGITS[n] : n < 20 ? TEENS[n - 10] : `${TENS[Math.floor(n / 10)]}${n % 10 ? ' ' + DIGITS[n % 10] : ''}`);
/** 27 → "twenty seven"; 715A → "seven one five A" (how highway numbers are read out). */
const roadNumber = (id) => { const [, d, s] = id.match(/^(\d+)([A-Z]?)$/); return (d.length < 3 ? small(+d) : [...d].map((x) => DIGITS[x]).join(' ')) + (s ? ` ${s}` : ''); };

export const HIGHWAYS = ('27 12 15 17 13 47 19 6 43 37 48 715 46 49 29 2 10 8 312 327 36 717A 215 415 113 217 512 16 317 515 206 127B 106 315 202 102 41 713A 627 229 110 35 102B 208 427 108 715A '
  + '129 112 315A 702 129A 310A 137A 42 517 717 115 45 313 710 310 717B 108B 127 31 127D 34 40 713 127C 329A 102A 116 306A 38 306 208A 317A 702C 327C 513 702A 510 117A 702D 127A 116A 302 217B 702B 32').split(' ');

const MANEUVERS = {
  left: 'turn left', right: 'turn right', 'slight-left': 'bear left', 'slight-right': 'bear right', 'sharp-left': 'take the sharp left', 'sharp-right': 'take the sharp right',
  uturn: 'make a U-turn when it is safe', straight: 'just keep going straight', 'fork-left': 'keep left at the fork', 'fork-right': 'keep right at the fork',
  merge: 'merge with the traffic', 'ramp-on': 'take the ramp', 'ramp-off': 'take the exit', 'end-left': 'turn left at the end of the road', 'end-right': 'turn right at the end of the road',
  roundabout: 'go around the roundabout', rb1: 'take the first exit at the roundabout', rb2: 'take the second exit at the roundabout', rb3: 'take the third exit at the roundabout', rb4: 'take the fourth exit at the roundabout',
  arrive: 'you will reach your destination',
};
const cap = (s) => s[0].toUpperCase() + s.slice(1);

export const LINES = {
  hello: "Hey, I'm right here with you. Let's get you there, safe and easy.",
  'hours-0': "It's less than an hour away.",
  ...Object.fromEntries(Array.from({ length: 24 }, (_, i) => [`hours-${i + 1}`, i ? `It's about ${small(i + 1)} hours from here. We'll take it nice and easy.` : "It's about an hour from here. We'll take it nice and easy."])),
  'hours-long': "It's a long one today. Let's stop and rest along the way.",
  demo: 'Demo drive started. Sit back. I will guide you.',
  back: "I'm back with you. Let's keep going.",
  reroute: "No problem at all. Let me find you a better way.",
  arrived: "And, you're here. Lovely driving. Take good care of yourself.",
  ...Object.fromEntries(Object.entries(MANEUVERS).flatMap(([k, t]) => [
    [`${k}@2k`, `In two kilometres, ${t}.`], [`${k}@500`, `In five hundred metres, ${t}.`], [`${k}@now`, k === 'arrive' ? "You're almost there." : `${cap(t)}.`]])),
  ...Object.fromEntries(HIGHWAYS.map((h) => [`nh-${h}`, `That's National Highway ${roadNumber(h)}.`])),
  'hz-blocked': 'Careful now. The road is reported blocked ahead.',
  'hz-landslide': 'Careful now. A landslide is reported ahead.',
  'hz-flood': 'Careful now. There is water on the road ahead.',
  'hz-bridge': 'Careful now. A bridge problem is reported ahead.',
  'hz-accident': 'Careful now. An accident is reported ahead.',
  'hz-traffic': 'Heads up. There is heavy traffic ahead.',
  'hz-fog': 'Careful now. Dense fog is reported ahead.',
  'hz-roadwork': 'Heads up. There is road work ahead.',
  'hz-official': 'Careful now. There is an official warning for the road ahead.',
  'km-0': "It's very close. Slow down now.",
  ...Object.fromEntries([1, 2, 3, 4, 5].map((k) => [`km-${k}`, `About ${small(k)} kilometre${k > 1 ? 's' : ''} away. Slow down, please.`])),
  'report-sent': "Got it. I've shared your report. Thank you for looking out for others.",
  'report-saved': "I've saved your report. I'll share it as soon as we have signal.",
  'check-in': "Hey, are you okay? We haven't moved for a while. Tap, I'm OK. If you don't answer, I will send an S O S.",
  'check-ok': "I'm so glad. Stay safe.",
  'sos-sent': 'Your S O S has been sent, with your location. If you are in danger, call one one two.',
  'sos-queued': 'There is no signal right now. Your S O S is saved, and I will send it the moment we reconnect. If you can, call one one two.',
  'sos-seen': 'The control room has seen your S O S.',
};

/** Clip ids for one turn. zone: '2k' | '500' | 'now' */
export function maneuverLines(step, zone) {
  const mod = (step.mod || '').replace(' ', '-');
  const side = /left/.test(mod) ? 'left' : /right/.test(mod) ? 'right' : null;
  let k;
  switch (step.type) {
    case 'arrive': k = 'arrive'; break;
    case 'roundabout': case 'rotary': case 'roundabout turn': k = step.exit >= 1 && step.exit <= 4 ? `rb${step.exit}` : 'roundabout'; break;
    case 'merge': k = 'merge'; break;
    case 'on ramp': k = 'ramp-on'; break;
    case 'off ramp': k = 'ramp-off'; break;
    case 'fork': k = side ? `fork-${side}` : 'straight'; break;
    case 'end of road': k = side ? `end-${side}` : 'straight'; break;
    default: k = MANEUVERS[mod] ? mod : 'straight';
  }
  const ids = [`${k}@${zone}`];
  const nh = (step.ref || '').match(/^NH[\s-]*(\d+)([A-Z]?)\b/i);
  const road = nh && `nh-${nh[1]}${nh[2].toUpperCase()}`;
  if (zone !== 'now' && k !== 'arrive' && LINES[road]) ids.push(road);
  return ids;
}
export const hoursLine = (min) => (min < 45 ? 'hours-0' : min > 24.5 * 60 ? 'hours-long' : `hours-${Math.max(1, Math.round(min / 60))}`);
