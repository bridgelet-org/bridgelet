import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ComponentProps } from 'react';
import { DetailsStep } from './details-step';

describe('DetailsStep first interaction (#1168)', () => {
  it('reports the message field as the first interaction', () => {
    const onFirstInteraction = vi.fn();
    const props = {
      state: { recipientName: '', recipientEmail: '', amountXlm: '', assetCode: 'XLM', memo: '' },
      onChange: vi.fn(),
      onFirstInteraction,
      onBack: vi.fn(),
      onNext: vi.fn(),
    } as unknown as ComponentProps<typeof DetailsStep>;
    render(<DetailsStep {...props} />);

    fireEvent.change(screen.getByLabelText(/memo|message/i), { target: { value: 'hi' } });

    expect(onFirstInteraction).toHaveBeenCalledWith('message');
  });
});
