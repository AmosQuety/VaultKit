import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ShareViewPage } from '../pages/public/ShareView';
import { StorageBar } from '../components/workspace/StorageBar';

const view = {
  link_type: 'asset',
  workspace: { name: 'Agency Alpha' },
  permission: 'view',
  is_whatsapp: true,
  expires_at: null,
  collection: null,
  assets: [{ id: 'a1', name: 'hero.png', file_type: 'image/png', size_bytes: 2048, blur_hash: null, preview_url: 'http://x/md.webp', download_url: null, approval_status: 'pending', uploaded_by: 'Amos', created_at: '2026-12-01T00:00:00Z' }]
};
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/s/:token" element={<ShareViewPage />} />
      </Routes>
    </MemoryRouter>
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
});

describe('WhatsApp approval page', () => {
  it('shows the file and sends an approval', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (init?.method === 'POST') return reply(200, { success: true, data: { message: 'Your response has been sent to Agency Alpha.' } });
      return reply(200, { success: true, data: view });
    });
    renderAt('/s/tok123456');
    expect(await screen.findByText('hero.png')).toBeInTheDocument();
    expect(screen.getByText('Agency Alpha')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /approve/i }));
    expect(await screen.findByText(/sent to Agency Alpha/)).toBeInTheDocument();
    const post = fetchMock.mock.calls.find((c) => (c[1] as RequestInit)?.method === 'POST')!;
    expect(String(post[0])).toBe('/api/v1/s/tok123456/action');
    expect(JSON.parse(String((post[1] as RequestInit).body))).toEqual({ action: 'approved' });
    expect((post[1] as RequestInit).credentials).toBe('omit');
  });

  it('asks for a note before sending a revision request', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_i, init) => (init?.method === 'POST' ? reply(200, { success: true, data: { message: 'Sent' } }) : reply(200, { success: true, data: view })));
    renderAt('/s/tok123456');
    fireEvent.click(await screen.findByRole('button', { name: /request revision/i }));
    const send = screen.getByRole('button', { name: /send revision request/i });
    expect(send).toBeDisabled();
    fireEvent.change(screen.getByLabelText('What to change'), { target: { value: 'Bolder font' } });
    expect(send).not.toBeDisabled();
    fireEvent.click(send);
    expect(await screen.findByText('Sent')).toBeInTheDocument();
  });

  it('prompts for a password and sends it in a header', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      if (headers['X-Share-Password'] === 'sesame') return reply(200, { success: true, data: view });
      return reply(401, { success: false, error: { code: headers['X-Share-Password'] ? 'INVALID_PASSWORD' : 'PASSWORD_REQUIRED', message: 'pw', status: 401 } });
    });
    renderAt('/s/tok123456');
    const input = await screen.findByLabelText('Password');
    fireEvent.change(input, { target: { value: 'wrong' } });
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    expect(await screen.findByText(/not right/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'sesame' } });
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    expect(await screen.findByText('hero.png')).toBeInTheDocument();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
  });

  it('explains an expired link', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(reply(410, { success: false, error: { code: 'LINK_EXPIRED', message: 'This link has expired', status: 410 } }));
    renderAt('/s/tok123456');
    expect(await screen.findByText('This link has expired')).toBeInTheDocument();
  });
});

describe('StorageBar', () => {
  it('turns to the warning colour at 80% and danger at 95%', () => {
    const { container, rerender } = render(<StorageBar used={10} quota={100} />);
    const bar = () => container.querySelector('.progress > span') as HTMLElement;
    expect(bar().style.background).toContain('--vk-accent');
    rerender(<StorageBar used={85} quota={100} />);
    expect(bar().style.background).toContain('--vk-warning');
    rerender(<StorageBar used={96} quota={100} />);
    expect(bar().style.background).toContain('--vk-danger');
  });
});
