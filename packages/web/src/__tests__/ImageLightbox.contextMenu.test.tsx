// Right-click on the full-size image viewer opens the app's own menu
// (todoist 6hpP3pfcH9r4Wfj6 — "patch should be able to right click on an image
// when viewing it big"). Copy image and download are otherwise only reachable
// from the corner buttons; the menu puts them under the pointer.

import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { ImageLightbox } from '../components/ImageLightbox.js';
import * as copyImage from '../lib/copyImage.js';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('ImageLightbox right-click menu', () => {
  it('opens the menu instead of the browser menu, and Copy image copies', async () => {
    const copy = vi.spyOn(copyImage, 'copyImageToClipboard').mockResolvedValue();
    const onClose = vi.fn();
    render(<ImageLightbox url="/a.png" alt="pic" onClose={onClose} />);
    const notPrevented = fireEvent.contextMenu(screen.getByAltText('pic'), {
      clientX: 40,
      clientY: 50,
    });
    expect(notPrevented).toBe(false);
    expect(screen.getByTestId('lightbox-menu')).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitem', { name: /copy image/i }));
    await waitFor(() => expect(copy).toHaveBeenCalledWith('/a.png'));
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.queryByTestId('lightbox-menu')).toBeNull();
  });

  it('offers a download of the original image', () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    render(<ImageLightbox url="/a.png" alt="pic" downloadName="x.png" onClose={() => {}} />);
    fireEvent.contextMenu(screen.getByAltText('pic'), { clientX: 40, clientY: 50 });
    fireEvent.click(screen.getByRole('menuitem', { name: /download image/i }));
    expect(click).toHaveBeenCalled();
  });

  it('Esc closes only the menu; a second Esc closes the viewer', () => {
    const onClose = vi.fn();
    render(<ImageLightbox url="/a.png" alt="pic" onClose={onClose} />);
    fireEvent.contextMenu(screen.getByAltText('pic'), { clientX: 40, clientY: 50 });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('lightbox-menu')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
  });
});

const transform = (): string => screen.getByAltText('pic').style.transform;

describe('ImageLightbox wheel', () => {
  it('scrolling while zoomed pans and keeps the zoom', () => {
    render(<ImageLightbox url="/a.png" alt="pic" onClose={vi.fn()} />);
    fireEvent.click(screen.getByAltText('pic'));
    expect(transform()).toContain('scale(2.5)');
    fireEvent.wheel(screen.getByAltText('pic'), { deltaY: 100, deltaX: 20 });
    expect(transform()).toContain('scale(2.5)');
    expect(transform()).toContain('translate(-20px, -100px)');
  });

  it('scrolling a fitted image still zooms it in', () => {
    render(<ImageLightbox url="/a.png" alt="pic" onClose={vi.fn()} />);
    fireEvent.wheel(screen.getByAltText('pic'), { deltaY: -100 });
    expect(transform()).not.toContain('scale(1)');
  });

  it('pinch (ctrl+wheel) changes the zoom while zoomed', () => {
    render(<ImageLightbox url="/a.png" alt="pic" onClose={vi.fn()} />);
    fireEvent.click(screen.getByAltText('pic'));
    fireEvent.wheel(screen.getByAltText('pic'), { deltaY: 50, ctrlKey: true });
    expect(transform()).not.toContain('scale(2.5)');
  });
});

describe('ImageLightbox drag', () => {
  it('dragging a zoomed image pans it and keeps the zoom after release', () => {
    render(<ImageLightbox url="/a.png" alt="pic" onClose={vi.fn()} />);
    const img = screen.getByAltText('pic');
    img.setPointerCapture = vi.fn();
    fireEvent.click(img);
    fireEvent.pointerDown(img, { clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(img, { clientX: 140, clientY: 120, pointerId: 1 });
    fireEvent.pointerUp(img, { pointerId: 1 });
    fireEvent.click(img);
    expect(transform()).toContain('scale(2.5)');
    expect(transform()).toContain('translate(40px, 20px)');
  });

  it('a plain click on a zoomed image still resets it', () => {
    render(<ImageLightbox url="/a.png" alt="pic" onClose={vi.fn()} />);
    const img = screen.getByAltText('pic');
    img.setPointerCapture = vi.fn();
    fireEvent.click(img);
    fireEvent.pointerDown(img, { clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerUp(img, { pointerId: 1 });
    fireEvent.click(img);
    expect(transform()).toContain('scale(1)');
  });
});
