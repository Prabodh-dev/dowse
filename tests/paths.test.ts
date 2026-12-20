import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { dataDir } from '../src/paths.js';

describe('dataDir', () => {
  it('uses XDG_DATA_HOME on Linux when it is absolute', () => {
    expect(
      dataDir({ platform: 'linux', env: { XDG_DATA_HOME: '/data/xdg' }, homedir: '/home/ann' }),
    ).toBe('/data/xdg/dowse');
  });

  it('falls back to ~/.local/share on Linux, also for empty or relative XDG_DATA_HOME', () => {
    for (const xdg of [undefined, '', 'relative/path']) {
      expect(
        dataDir({ platform: 'linux', env: { XDG_DATA_HOME: xdg }, homedir: '/home/ann' }),
      ).toBe('/home/ann/.local/share/dowse');
    }
  });

  it('uses Application Support on macOS', () => {
    expect(dataDir({ platform: 'darwin', env: {}, homedir: '/Users/ann' })).toBe(
      '/Users/ann/Library/Application Support/dowse',
    );
  });

  it('uses LOCALAPPDATA on Windows', () => {
    expect(
      dataDir({
        platform: 'win32',
        env: { LOCALAPPDATA: 'C:\\Users\\ann\\AppData\\Local' },
        homedir: 'C:\\Users\\ann',
      }),
    ).toBe('C:\\Users\\ann\\AppData\\Local\\dowse');
  });

  it('falls back to AppData\\Local on Windows when LOCALAPPDATA is missing', () => {
    expect(dataDir({ platform: 'win32', env: {}, homedir: 'C:\\Users\\ann' })).toBe(
      'C:\\Users\\ann\\AppData\\Local\\dowse',
    );
  });

  it('lets DOWSE_HOME win on every platform', () => {
    expect(
      dataDir({
        platform: 'linux',
        env: { DOWSE_HOME: '/tmp/x', XDG_DATA_HOME: '/y' },
        homedir: '/h',
      }),
    ).toBe('/tmp/x');
    expect(dataDir({ platform: 'darwin', env: { DOWSE_HOME: '/tmp/x' }, homedir: '/h' })).toBe(
      '/tmp/x',
    );
    expect(
      dataDir({ platform: 'win32', env: { DOWSE_HOME: 'D:\\dowse-data' }, homedir: 'C:\\u' }),
    ).toBe('D:\\dowse-data');
  });

  it('resolves a relative DOWSE_HOME to an absolute path', () => {
    const result = dataDir({
      platform: process.platform,
      env: { DOWSE_HOME: 'rel' },
      homedir: '/h',
    });
    expect(path.isAbsolute(result)).toBe(true);
  });
});
