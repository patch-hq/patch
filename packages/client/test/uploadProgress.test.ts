import { beforeEach, describe, expect, it } from 'vitest';
import { inFlightOf, uploadProgress, useUploadProgress } from '../src/index.js';

beforeEach(() => useUploadProgress.setState({ fractions: {} }));

describe('upload progress', () => {
  it('holds the fraction of each file on its way, and drops it when the file is done', () => {
    uploadProgress.set('m1', 'a', 0.4);
    uploadProgress.set('m1', 'b', 0.2);
    uploadProgress.set('m2', 'a', 0.9);
    expect(inFlightOf(useUploadProgress.getState(), 'm1', ['a', 'b', 'c'])).toBeCloseTo(0.6);
    uploadProgress.clear('m1', 'a');
    expect(inFlightOf(useUploadProgress.getState(), 'm1', ['a', 'b'])).toBeCloseTo(0.2);
    expect(inFlightOf(useUploadProgress.getState(), 'm2', ['a'])).toBeCloseTo(0.9);
  });
});
