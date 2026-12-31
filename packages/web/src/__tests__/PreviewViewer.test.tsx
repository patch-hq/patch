// Right-click on the full-size image viewer opens the app's own menu
// (todoist 6hpP3pfcH9r4Wfj6 — "patch should be able to right click on an image
// when viewing it big"). Copy image and download are otherwise only reachable
// from the corner buttons; the menu puts them under the pointer.

import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { galleryOf, imagePreview, useGallery, type Preview } from '@patch/client';
import { PreviewViewer } from '../components/preview/PreviewViewer.js';
import * as copyImage from '../lib/copyImage.js';

const viewer = (onClose: () => void = vi.fn()) => (
  <PreviewViewer gallery={galleryOf(imagePreview('/a.png', 'pic'), onClose)} />
);

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('PreviewViewer right-click menu', () => {
  it('opens the menu instead of the browser menu, and Copy image copies', async () => {
    const copy = vi.spyOn(copyImage, 'copyImageToClipboard').mockResolvedValue();
    const onClose = vi.fn();
    render(viewer(onClose));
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
    render(viewer());
    fireEvent.contextMenu(screen.getByAltText('pic'), { clientX: 40, clientY: 50 });
    fireEvent.click(screen.getByRole('menuitem', { name: /download image/i }));
    expect(click).toHaveBeenCalled();
  });

  it('Esc closes only the menu; a second Esc closes the viewer', () => {
    const onClose = vi.fn();
    render(viewer(onClose));
    fireEvent.contextMenu(screen.getByAltText('pic'), { clientX: 40, clientY: 50 });
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('lightbox-menu')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
  });
});

const transform = (): string => screen.getByAltText('pic').style.transform;

describe('PreviewViewer wheel', () => {
  it('scrolling while zoomed pans and keeps the zoom', () => {
    render(viewer());
    fireEvent.click(screen.getByAltText('pic'));
    expect(transform()).toContain('scale(2.5)');
    fireEvent.wheel(screen.getByAltText('pic'), { deltaY: 100, deltaX: 20 });
    expect(transform()).toContain('scale(2.5)');
    expect(transform()).toContain('translate(-20px, -100px)');
  });

  it('scrolling a fitted image still zooms it in', () => {
    render(viewer());
    fireEvent.wheel(screen.getByAltText('pic'), { deltaY: -100 });
    expect(transform()).not.toContain('scale(1)');
  });

  it('pinch (ctrl+wheel) changes the zoom while zoomed', () => {
    render(viewer());
    fireEvent.click(screen.getByAltText('pic'));
    fireEvent.wheel(screen.getByAltText('pic'), { deltaY: 50, ctrlKey: true });
    expect(transform()).not.toContain('scale(2.5)');
  });
});

describe('PreviewViewer drag', () => {
  it('dragging a zoomed image pans it and keeps the zoom after release', () => {
    render(viewer());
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
    render(viewer());
    const img = screen.getByAltText('pic');
    img.setPointerCapture = vi.fn();
    fireEvent.click(img);
    fireEvent.pointerDown(img, { clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerUp(img, { pointerId: 1 });
    fireEvent.click(img);
    expect(transform()).toContain('scale(1)');
  });
});

describe('PreviewViewer gallery', () => {
  const previews: Preview[] = [
    imagePreview('/a.png', 'a.png'),
    { kind: 'document', url: '/quote-page', name: 'quote.docx', file: '/quote.docx' },
    { kind: 'pdf', url: '/plan.pdf', name: 'plan.pdf', file: '/plan.pdf' },
  ];

  function Set({ of }: { of: readonly Preview[] }) {
    const { gallery, show } = useGallery();
    return (
      <>
        <button onClick={() => show(of, of[0]!.url)}>open</button>
        {gallery ? <PreviewViewer gallery={gallery} /> : null}
      </>
    );
  }
  const openSet = (of: readonly Preview[] = previews): void => {
    render(<Set of={of} />);
    fireEvent.click(screen.getByText('open'));
  };
  const name = (): string | null => screen.getByTestId('lightbox-name').textContent;

  it('steps with the arrow keys and buttons, and stops at either end', async () => {
    openSet();
    expect(screen.getByTestId('lightbox-pos')).toHaveTextContent('1 of 3');
    expect(screen.getByTestId('lightbox-prev')).toBeDisabled();
    fireEvent.keyDown(window, { key: 'ArrowLeft' });
    expect(name()).toBe('a.png');
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(name()).toBe('quote.docx');
    fireEvent.click(screen.getByTestId('lightbox-next'));
    expect(name()).toBe('plan.pdf');
    expect(await screen.findByTestId('lightbox-open-pdf')).toHaveAttribute('href', '/plan.pdf');
    expect(screen.getByTestId('lightbox-next')).toBeDisabled();
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(name()).toBe('plan.pdf');
  });

  it('shows a document in a frame that runs no script, with the file itself to download', async () => {
    openSet(previews.slice(1));
    const frame = await screen.findByTestId('lightbox-frame');
    expect(frame).toHaveAttribute('src', '/quote-page');
    expect(frame.getAttribute('sandbox')).not.toContain('allow-scripts');
    expect(screen.getByTestId('lightbox-download')).toHaveAttribute('href', '/quote.docx');
    expect(screen.queryByTestId('lightbox-copy')).toBeNull();
  });

  it('starts each picture fitted', () => {
    openSet([imagePreview('/a.png', 'a.png'), imagePreview('/b.png', 'b.png')]);
    fireEvent.click(screen.getByAltText('a.png'));
    expect(screen.getByAltText('a.png').style.transform).toContain('scale(2.5)');
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    expect(screen.getByAltText('b.png').style.transform).toContain('scale(1)');
  });

  it('has no arrows with one preview, and says when a picture cannot be loaded', () => {
    openSet(previews.slice(0, 1));
    expect(screen.queryByTestId('lightbox-next')).toBeNull();
    fireEvent.error(screen.getByAltText('a.png'));
    expect(screen.getByTestId('lightbox-error')).toHaveTextContent('could not be loaded');
  });
});
