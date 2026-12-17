import { render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { analytics } from '@/lib/analytics';
import { PageViewTracker } from './page-view-tracker';

describe('PageViewTracker (#1166)', () => {
  afterEach(() => vi.restoreAllMocks());

  it('reports Page Viewed once for the homepage', () => {
    const pageViewed = vi.spyOn(analytics, 'pageViewed').mockImplementation(() => undefined);

    render(<PageViewTracker page="homepage" />);

    expect(pageViewed).toHaveBeenCalledTimes(1);
    expect(pageViewed).toHaveBeenCalledWith(expect.objectContaining({ page: 'homepage' }));
  });
});
