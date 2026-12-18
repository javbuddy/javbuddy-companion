import { describe, expect, it } from 'vitest';
import { findCodes } from './codes';

const codes = (text: string, opts?: Parameters<typeof findCodes>[1]) => findCodes(text, opts).map((m) => m.code);

describe('findCodes', () => {
  it('finds plain codes', () => {
    expect(codes('Watch ABP-123 and SSIS-001 today')).toEqual(['ABP-123', 'SSIS-001']);
  });

  it('keeps a numeric distributor prefix', () => {
    expect(codes('300MIUM-123 / 118ABP-001')).toEqual(['300MIUM-123', '118ABP-001']);
  });

  it('normalizes FC2 in all its spellings', () => {
    expect(codes('FC2-PPV-1234567, fc2 ppv 2345678, FC2-3456789, FC2PPV4567890')).toEqual([
      'FC2-PPV-1234567',
      'FC2-PPV-2345678',
      'FC2-PPV-3456789',
      'FC2-PPV-4567890',
    ]);
  });

  it('finds codes in brackets and file names', () => {
    expect(codes('[Group] ABP-123 1080p.mp4')).toEqual(['ABP-123']);
    expect(codes('IPX-456.mp4')).toEqual(['IPX-456']);
  });

  it('allows a letter suffix but not more digits', () => {
    expect(codes('SSIS-001ch SSIS-002C ABP-123456')).toEqual(['SSIS-001', 'SSIS-002']);
  });

  it('ignores denylisted look-alikes', () => {
    expect(codes('UTF-8 COVID-19 SHA-256 ISO-9001 RTX-4090 CVE-2024')).toEqual([]);
  });

  it('does not match inside longer tokens', () => {
    expect(codes('XYZABCDEFG-123 aABP-123')).toEqual([]);
  });

  it('is case-sensitive unless asked', () => {
    expect(codes('abp-123')).toEqual([]);
    expect(codes('abp-123', { ignoreCase: true, allowNoHyphen: false })).toEqual(['ABP-123']);
  });

  it('accepts codes without a hyphen only when asked', () => {
    expect(codes('ABP123')).toEqual([]);
    expect(codes('ABP123 and SSIS001', { ignoreCase: false, allowNoHyphen: true })).toEqual(['ABP-123', 'SSIS-001']);
    expect(codes('H264 MP4', { ignoreCase: false, allowNoHyphen: true })).toEqual([]);
  });

  it('reports offsets of the matched text', () => {
    const [m] = findCodes('see [ABP-123]');
    expect(m).toEqual({ index: 5, length: 7, code: 'ABP-123' });
  });
});
