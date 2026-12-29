import { describe, expect, it } from 'vitest';
import { storyCaption } from '../src/story';

describe('status-ready card', () => {
  it('shows only known fields, in the status format', () => {
    const text = storyCaption({ title: '2016 MINI Cooper S', kilometers: 25000, fuel: 'Petrol' });
    expect(text).toContain('*2016 MINI Cooper S*');
    expect(text).toContain('*FOR SALE*');
    expect(text).not.toContain('Rs ');
    expect(text).not.toContain('RC ');
    expect(text).toContain('25,000 km');
    expect(text).toContain('Petrol');
    expect(text).toContain('Give Best Offer');
    expect(text).not.toContain('Insur');
    expect(text).not.toContain('undefined');
  });

  it('omits owner and insurance when not known', () => {
    const text = storyCaption({ title: 'Kia Seltos' });
    expect(text).not.toContain('👤');
    expect(text).not.toContain('🛡️');
  });
});
