// Status-ready card the dealer shares on WhatsApp Status / stories after the car is posted.
// Only fields we actually know are shown; nothing is invented.

import { rupees } from './replies';

export interface StoryInput {
  title: string;
  price?: number;
  kilometers?: number;
  fuel?: string;
  owners?: string;
  insurance?: string;
  registration?: string;
  city?: string;
}

export function storyCaption(c: StoryInput): string {
  const lines: string[] = [`🚘 *${c.title}*`, '', '*FOR SALE* 🚗'];
  if (c.price) lines.push(`💰 ${rupees(c.price)}`);
  if (c.registration) lines.push(`🪪 RC ${c.registration}`);
  if (c.owners) lines.push(`👤 ${c.owners}`);
  if (c.insurance) lines.push(`🛡️ Insur: ${c.insurance}`);
  if (c.kilometers) lines.push(`🛣️ ${c.kilometers.toLocaleString('en-IN')} km`);
  if (c.fuel) lines.push(`⛽ ${c.fuel}`);
  lines.push(`📍 ${c.city ?? 'Nagpur'}`);
  lines.push('', '_Give Best Offer_');
  return lines.join('\n');
}
