// Every WhatsApp text the bot sends to the dealer. Kept plain and easy to read on a phone:
// short lines, *bold* labels (WhatsApp formatting), a blank line between sections, no emoji.

import type { RequiredField } from './dealersip/parse';
import { plateInVin } from './dealersip/rc';

export function rupees(n: number): string {
  return `Rs ${Math.round(n).toLocaleString('en-IN')}`;
}

const FIELD_HELP: Record<RequiredField, { label: string; example: string }> = {
  model: { label: 'make, model and variant', example: 'model: Maruti Suzuki Baleno Delta' },
  year: { label: 'year of the car', example: 'year: 2020' },
  kilometers: { label: 'kilometres driven, full number', example: 'km: 58000' },
  price: { label: 'price, full number', example: 'price: 650000' },
  exteriorColor: { label: 'colour', example: 'color: White' },
  interiorColor: { label: 'interior colour', example: 'interior: Black' },
  vin: { label: '17-character VIN (chassis number)', example: 'vin: MA3EWB22S00123456' },
};

export interface MissingReply {
  title: string;
  missing: RequiredField[];
  /** Short paragraphs shown before the list (RC result, conflicts, wrong price...). */
  notes: string[];
  /** Dealersip trims close to what the dealer sent, shown when the model is not found. */
  modelChoices: string[];
  /** The dealer named a model, but it is not in the Dealersip list. */
  modelGiven: boolean;
  /** No RC number was sent: suggest it, it fills most fields. */
  suggestRc: boolean;
}

export function missingDetails(r: MissingReply): string {
  const parts: string[] = [`*Car received: ${r.title}*\nNot listed yet. Some details are missing.`];
  parts.push(...r.notes);

  const asks: string[] = [];
  for (const field of r.missing) {
    const help = FIELD_HELP[field];
    if (field === 'model' && r.modelGiven) {
      const lines = [`*model:* "${r.title}" is not in the Dealersip model list.`];
      if (r.modelChoices.length > 0) {
        lines.push('Dealersip has:', ...r.modelChoices.map((c) => `- ${c}`));
        lines.push(`example: model: ${r.modelChoices[0]}`);
      } else {
        lines.push('Send the exact model and variant, or add it in Dealersip first (Makes & Models).');
      }
      asks.push(lines.join('\n'));
    } else {
      asks.push(`*${help.example.split(':')[0]}:* ${help.label}\nexample: ${help.example}`);
    }
  }
  parts.push(`*Please reply with:*\n\n${asks.join('\n\n')}`);

  if (r.suggestRc && r.missing.some((f) => f === 'model' || f === 'vin' || f === 'year')) {
    parts.push('*Tip:* send the RC number, example: rc: MH12AB1234\nModel, year, VIN and colour are then filled automatically.');
  }
  parts.push('Send everything in one message, then send *done*.\nTo drop this car, send *cancel*.');
  return parts.join('\n\n');
}

export function listed(r: {
  trimName: string; year?: number; price: number; kilometers: number; color?: string;
  rc?: string; pid: number; uploaded: number; photos: number; link?: string | null; notes?: string[]; client?: string;
}): string {
  const rows = [
    `*Car:* ${r.trimName}`,
    r.year ? `*Year:* ${r.year}` : null,
    `*Price:* ${rupees(r.price)}`,
    `*Kilometres:* ${r.kilometers.toLocaleString('en-IN')} km`,
    r.color ? `*Colour:* ${r.color}` : null,
    r.rc ? `*RC:* ${r.rc}` : null,
    r.client ? `*Client:* ${r.client}` : null,
    `*Stock no:* ${r.pid}`,
    `*Photos:* ${r.uploaded} of ${r.photos} uploaded`,
  ].filter(Boolean).join('\n');
  const parts = ['*Car listed on the website*', rows, ...(r.notes ?? [])];
  if (r.photos === 0) parts.push('No photos were received. Send photos with the next car.');
  if (r.link) parts.push(`*View listing:*\n${r.link}`);
  return parts.join('\n\n');
}

export function alreadyListed(title: string, carNumber: string, client?: string): string {
  return `*Already listed*\n\n${title} (${carNumber}) is already on the website.\nIt was not posted again on the website.${client ? `\n*Client:* ${client}` : ''}`;
}

/** The AI that reads the photos is not working: the dealer answers the questions instead. */
export function photosNotRead(): string {
  return 'The photos could not be read automatically, so please answer the questions.';
}

export function nothingReceived(): string {
  return '*Nothing new to check.*\nIf your car got no reply, send its photos and details again, then *done*.';
}

/** First message from the dealer: sell or buy. */
export function menu(): string {
  return '*Capital Cars*\nWhat do you want to do?\n\n*1* Sell a car\n*2* Buy a car\n\nReply with 1 or 2.';
}

export function sellStart(): string {
  return '*Sell a car*\n1. Send photos of one car.\n2. Send price and km in one message, example: _4.4 lakh, 54000 km_\n3. Send *done*.\n\nTo drop this car, send *cancel*.';
}

export function buyAsk(): string {
  return '*Buy a car*\nWhich car do you want?\nType the model or your budget.\n\nExample: XUV700\nExample: automatic under 10 lakh\n\nTo go back, send *hi*.';
}

/** The dealer asked for a car ("Required Hyundai Venue") without the menu. */
export function buyOn(car: string): string {
  return `*Buy a car is on.*\nSend the car name once more, example: ${car || 'Hyundai Venue'}\n\nTo go back, send *hi*.`;
}

export function cancelled(): string {
  return '*Cancelled*\n\nThis car was dropped. Send the next car any time.';
}

export function websiteRefused(reason: string): string {
  return `*Not listed on the website*\nThe website said: ${reason}\nSend the missing or correct detail, then *done*. No need to send the photos again.`;
}

export function systemError(): string {
  return '*Not listed: system problem*\n\nPlease send *done* in a few minutes to try again.\nNo need to send the photos again.';
}

/** A second car arrived while the first is still open. Nothing is dropped; the dealer chooses. */
export function carWaiting(openTitle: string, newTitle: string): string {
  return [
    `*Still open: ${openTitle}*`,
    `The ${newTitle} was NOT added yet, to keep the two cars apart.`,
    '*Choose:*\n*done* → post ' + openTitle + ' now (then send the next car)\n*cancel* → drop ' + openTitle + ' (then send the next car)',
  ].join('\n\n');
}

export function mixedCars(names: string[]): string {
  return [
    '*Two different cars found*',
    `This batch has photos or details of: ${names.join(' and ')}.\nNothing was listed. Send the photos again.`,
    '*Please send one car at a time:*\n1. Photos of one car\n2. Its details (or rc: number)\n3. *done*\n\nWait for the reply, then send the next car.',
  ].join('\n\n');
}

// ── notes used inside missingDetails ──

export function rcFound(rc: string, what: string): string {
  return `*From RC ${rc}:* ${what}`;
}

export function rcNotFound(rc: string, reason?: string): string {
  return `*RC ${rc} not found.*${reason && !/not found/i.test(reason) ? ` (${reason})` : ''}\nCheck the number, or send the details yourself.`;
}

export function rcMismatch(rc: string, rcCar: string, sentCar: string): string {
  return `*RC and car do not match.*\nRC ${rc} is a ${rcCar}, but your message shows a ${sentCar}.\nSend the correct rc, or send model: to choose the model yourself.`;
}

export function priceLooksWrong(price: number): string {
  return `*Price looks wrong:* ${rupees(price)}\nSend the full price, example: price: 1850000`;
}

export function previousDropped(title: string): string {
  return `*Previous car not listed:* ${title} was waiting for details.\nIt was dropped because you sent a different car.`;
}

export function photosNotUsed(count: number, label: string): string {
  return count === 1
    ? `*1 photo not used:* it looks like a ${label}, not this car.`
    : `*${count} photos not used:* they look like a ${label}, not this car.`;
}

export function rcUnavailable(rc: string): string {
  return `*RC check not available right now* (government service is down).
Send *done* later and RC ${rc} is checked again.`;
}

export function ownModel(name: string): string {
  return `*${name}* is not in the Dealersip model list.\nIt goes to Facebook and Instagram with this name, not to the website. To list it on the website, add the model in Dealersip first.`;
}

/** The website only takes a model from its list; the posts carry the dealer's own name. */
export function socialName(own: string, website: string): string {
  return `*Name on Facebook and Instagram:* ${own}\n*Name on the website:* ${website}`;
}

export function modelKept(name: string): string {
  return `*Model kept as you chose:* ${name}\nIf the RC is right, send model: and the correct name.`;
}

export function posting(): string {
  return '*Posting your car now.*\nThis takes about 1 minute. You will get the link here.';
}

export function checking(): string {
  return '*Checking your car now.*\nThis takes about 1 minute. You will get a reply here.';
}

export function received(waitSeconds: number): string {
  return `*Received.* Send all photos and details of this car.\nThe car is checked ${waitSeconds} seconds after your last message, or send *done* to start now.`;
}

export function loginNeeded(link: string | null): string {
  return link
    ? `*Dealersip login needed*\n\nCars sent now are waiting and will be posted after login.\n\nTap the link and log in (about 1 minute):\n${link}`
    : '*Dealersip login needed*\n\nCars sent now are waiting and will be posted after login.\nPlease ask your admin to log in to Dealersip again.';
}

export function plateRead(rc: string): string {
  return `*Number plate read from the photos:* ${rc}\nIf this is wrong, send the correct one, example: rc: MH12AB1234`;
}

/** A single question: what the bot has so far, any notes, then the question. */
export function questionMessage(title: string, summary: string, notes: string[], question: string): string {
  return [`*${title || 'Car received'}*\n${summary}`, ...notes, question].join('\n\n');
}

/** Everything the listing will show, before the dealer confirms. */
export function readyToPost(r: {
  trimName: string; year?: number; price: number; kilometers: number; color?: string; interior?: string;
  rc?: string; vin?: string; photos: number; notes?: string[]; client?: string; owners?: string; insurance?: string;
}): string {
  const rows = [
    `*Car:* ${r.trimName}`,
    r.year ? `*Year:* ${r.year}` : null,
    `*Price:* ${rupees(r.price)}`,
    `*Kilometres:* ${r.kilometers.toLocaleString('en-IN')} km`,
    r.color ? `*Colour:* ${r.color}` : null,
    r.interior ? `*Interior:* ${r.interior}` : null,
    r.rc ? `*RC:* ${r.rc}` : null,
    r.vin ? `*VIN:* ${r.vin}${plateInVin(r.vin) ? ' (number plate)' : ''}` : null,
    r.owners ? `*Owner:* ${r.owners}` : null,
    r.insurance ? `*Insurance:* ${r.insurance}` : null,
    r.client ? `*Client:* ${r.client}` : null,
    `*Photos:* ${r.photos}`,
  ].filter(Boolean).join('\n');
  return ['*Ready to post*', rows, ...(r.notes ?? [])].join('\n\n');
}
