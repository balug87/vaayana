// @vitest-environment jsdom
import { createElement } from 'react';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ScanIsbn } from './ScanIsbn';

const stopTrack = vi.fn();
const detect = vi.fn();
beforeEach(() => {
  detect.mockReset().mockResolvedValueOnce([]).mockResolvedValueOnce([{ rawValue: '4006381333931', format: 'ean_13' }])
    .mockResolvedValue([{ rawValue: '9780306406157', format: 'ean_13' }]);
  vi.stubGlobal('BarcodeDetector', Object.assign(class { detect = detect; }, { getSupportedFormats: async () => ['ean_13'] }));
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: vi.fn().mockResolvedValue({ getTracks: () => [{ stop: stopTrack }] }) } });
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); stopTrack.mockReset(); });

describe('Scan barcode', () => {
  it('reads the first valid ISBN, passes it on, and stops the camera', async () => {
    const onIsbn = vi.fn();
    const view = render(createElement(ScanIsbn, { label: 'Scan the book barcode', onIsbn }));
    fireEvent.click(await view.findByRole('button', { name: 'Scan barcode' }));
    expect(view.getByRole('group', { name: 'Scan the book barcode' })).toBeTruthy();
    await waitFor(() => expect(onIsbn).toHaveBeenCalledWith('9780306406157'), { timeout: 3000 });
    expect(onIsbn).toHaveBeenCalledOnce(); // The product barcode before it was ignored.
    expect(stopTrack).toHaveBeenCalled();
    expect(view.queryByRole('group', { name: 'Scan the book barcode' })).toBeNull();
    expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledWith({ video: { facingMode: 'environment' }, audio: false });
  });
  it('stops the camera when the reader stops scanning, and explains a refused camera', async () => {
    detect.mockReset().mockResolvedValue([]);
    const view = render(createElement(ScanIsbn, { label: 'Scan the book barcode', onIsbn: vi.fn() }));
    fireEvent.click(await view.findByRole('button', { name: 'Scan barcode' }));
    await waitFor(() => expect(detect).toHaveBeenCalled());
    fireEvent.click(view.getByRole('button', { name: 'Stop scanning' }));
    expect(stopTrack).toHaveBeenCalled();
    vi.mocked(navigator.mediaDevices.getUserMedia).mockRejectedValue(new DOMException('Denied', 'NotAllowedError'));
    fireEvent.click(view.getByRole('button', { name: 'Scan barcode' }));
    expect(await view.findByText('The camera could not start. Allow camera access for Vaayana, or type the ISBN.')).toBeTruthy();
  });
  it('explains when the barcode reader cannot load, and turns the camera off', async () => {
    vi.stubGlobal('BarcodeDetector', undefined);
    vi.doMock('../services/barcode-reader', () => { throw new Error('offline'); });
    const view = render(createElement(ScanIsbn, { label: 'Scan the book barcode', onIsbn: vi.fn() }));
    fireEvent.click(await view.findByRole('button', { name: 'Scan barcode' }));
    expect(await view.findByText('The barcode reader could not load. Check the connection, or type the ISBN.')).toBeTruthy();
    expect(stopTrack).toHaveBeenCalled();
    expect(view.queryByRole('group', { name: 'Scan the book barcode' })).toBeNull();
    vi.doUnmock('../services/barcode-reader');
  });
  it('shows nothing where the browser has no camera', async () => {
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: undefined });
    const view = render(createElement(ScanIsbn, { label: 'Scan the book barcode', onIsbn: vi.fn() }));
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(view.container.innerHTML).toBe('');
  });
  it('calls the latest callback when the scan finishes, and names compact buttons by book', async () => {
    let release!: () => void;
    detect.mockReset().mockImplementationOnce(() => new Promise(resolve => { release = () => resolve([{ rawValue: '9780306406157', format: 'ean_13' }]); }));
    const first = vi.fn(), second = vi.fn();
    const props = { compact: true, label: 'Scan the barcode of Invented Book', stopLabel: 'Stop scanning the barcode of Invented Book' };
    const view = render(createElement(ScanIsbn, { ...props, onIsbn: first }));
    fireEvent.click(await view.findByRole('button', { name: 'Scan the barcode of Invented Book' }));
    expect(view.getByRole('button', { name: 'Stop scanning the barcode of Invented Book' })).toBeTruthy();
    await waitFor(() => expect(detect).toHaveBeenCalled());
    view.rerender(createElement(ScanIsbn, { ...props, onIsbn: second }));
    release();
    await waitFor(() => expect(second).toHaveBeenCalledWith('9780306406157'));
    expect(first).not.toHaveBeenCalled();
  });
  it('turns the camera off when scanning becomes unavailable', async () => {
    detect.mockReset().mockResolvedValue([]);
    const view = render(createElement(ScanIsbn, { label: 'Scan the book barcode', onIsbn: vi.fn() }));
    fireEvent.click(await view.findByRole('button', { name: 'Scan barcode' }));
    await waitFor(() => expect(detect).toHaveBeenCalled());
    view.rerender(createElement(ScanIsbn, { label: 'Scan the book barcode', onIsbn: vi.fn(), disabled: true }));
    await waitFor(() => expect(stopTrack).toHaveBeenCalled());
    expect(view.queryByRole('group', { name: 'Scan the book barcode' })).toBeNull();
  });
  it('gives up after a minute without a barcode', async () => {
    detect.mockReset().mockResolvedValue([]);
    const view = render(createElement(ScanIsbn, { label: 'Scan the book barcode', onIsbn: vi.fn() }));
    const button = await view.findByRole('button', { name: 'Scan barcode' });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      fireEvent.click(button);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(stopTrack).toHaveBeenCalled();
      expect(await view.findByText('No barcode found. Try again, or type the ISBN.')).toBeTruthy();
    } finally { vi.useRealTimers(); }
  });
});
