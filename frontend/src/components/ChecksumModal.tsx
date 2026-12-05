import React, { useState } from 'react';
import { api } from '../api';
import type { ByteOrder, ChecksumBlockResult } from '../types';

interface ChecksumModalProps {
  projectId: string;
  activeVersionId: string;
  results: ChecksumBlockResult[];
  onUpdated: (nextResults: ChecksumBlockResult[]) => void;
  onClose: () => void;
}

export const ChecksumModal: React.FC<ChecksumModalProps> = ({
  projectId,
  activeVersionId,
  results,
  onUpdated,
  onClose,
}) => {
  const [name, setName] = useState('User Sector Sum32');
  const [algorithm, setAlgorithm] = useState<'sum8' | 'sum16' | 'sum32' | 'xor16' | 'crc16' | 'crc32'>('sum32');
  const [byteOrder, setByteOrder] = useState<ByteOrder>('lohi');
  const [startHex, setStartHex] = useState('0x60000');
  const [endHex, setEndHex] = useState('0x6FFF8');
  const [csHex, setCsHex] = useState('0x6FFF8');
  const [complement, setComplement] = useState<'none' | 'ones' | 'twos'>('none');
  const [busy, setBusy] = useState(false);

  const handleFixAll = async () => {
    if (activeVersionId === 'ori') {
      alert('Эталонная стоковая прошивка ORI не изменяется.');
      return;
    }
    setBusy(true);
    try {
      const fixed = await api.fixChecksums(projectId);
      onUpdated(fixed);
    } catch (err) {
      alert((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleAddCustom = async (e: React.FormEvent) => {
    e.preventDefault();
    const s = parseInt(startHex.replace(/^0x/i, ''), 16);
    const en = parseInt(endHex.replace(/^0x/i, ''), 16);
    const ca = parseInt(csHex.replace(/^0x/i, ''), 16);
    if ([s, en, ca].some(Number.isNaN)) {
      alert('Проверьте корректность шестнадцатеричных адресов.');
      return;
    }
    setBusy(true);
    try {
      const res = await api.addCustomChecksum(projectId, {
        name,
        algorithm,
        byte_order: byteOrder,
        start_address: s,
        end_address: en,
        checksum_address: ca,
        complement,
      });
      onUpdated(res);
    } catch (err) {
      alert((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const invalidCount = results.filter((r) => !r.valid).length;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card wide" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header-row">
          <h3>Модульный контроль и пересчёт контрольных сумм (Checksum Engine)</h3>
          <button className="btn-secondary" onClick={onClose}>
            ✕ Закрыть
          </button>
        </div>

        <p className="muted-note">
          Движок автоматически находит аппаратные блоки КС по эталону <code>ORI</code> (пары{' '}
          <code>Bosch C167 Sum32+Inverse</code>, секторные и полные <code>IEEE CRC32 / Sum32</code>), а также проверяет
          пользовательские диапазоны перед записью прошивки в ЭБУ.
        </p>

        <div className="cs-summary-banner">
          {invalidCount === 0 ? (
            <span className="cs-ok-text">
              ✓ Все контрольные суммы корректны ({results.length} блоков проверено). Прошивка готова к экспорту во флешер!
            </span>
          ) : (
            <span className="cs-bad-text">
              ⚠ Обнаружено несовпадение КС в {invalidCount} из {results.length} блоков после тюнинга! Обязательно нажмите
              «Пересчитать и исправить все КС».
            </span>
          )}

          <button
            className="btn-primary"
            disabled={busy || activeVersionId === 'ori'}
            onClick={handleFixAll}
          >
            Пересчитать и исправить все КС
          </button>
        </div>

        <table className="cs-table">
          <thead>
            <tr>
              <th>Блок / Сектор</th>
              <th>Алгоритм</th>
              <th>Диапазон расчёта</th>
              <th>Адрес КС</th>
              <th>В прошивке</th>
              <th>Расчётное</th>
              <th>Статус</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {results.map((r) => (
              <tr key={r.plugin_id}>
                <td>{r.name}</td>
                <td>{r.algorithm}</td>
                <td className="mono">
                  0x{r.start_address.toString(16).toUpperCase()} – 0x
                  {r.end_address.toString(16).toUpperCase()}
                </td>
                <td className="mono">0x{r.checksum_address.toString(16).toUpperCase()}</td>
                <td className="mono">{r.stored_value}</td>
                <td className="mono">{r.calculated_value}</td>
                <td>
                  <span className={r.valid ? 'pill-valid' : 'pill-invalid'}>
                    {r.valid ? 'OK' : 'INVALID'}
                  </span>
                </td>
                <td>
                  {r.plugin_id.startsWith('cs_') && (
                    <button
                      className="btn-mini"
                      onClick={async () => {
                        const next = await api.deleteCustomChecksum(projectId, r.plugin_id);
                        onUpdated(next);
                      }}
                    >
                      Удалить
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>

        <details className="custom-cs-details">
          <summary>+ Добавить пользовательский диапазон контрольной суммы (для нестандартных ЭБУ)</summary>
          <form onSubmit={handleAddCustom} className="custom-cs-form">
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="Название блока" />
            <select value={algorithm} onChange={(e) => setAlgorithm(e.target.value as typeof algorithm)}>
              <option value="sum8">Sum 8-bit</option>
              <option value="sum16">Sum 16-bit</option>
              <option value="sum32">Sum 32-bit (Words)</option>
              <option value="xor16">XOR 16-bit</option>
              <option value="crc16">CRC16-CCITT</option>
              <option value="crc32">IEEE CRC32</option>
            </select>
            <select value={byteOrder} onChange={(e) => setByteOrder(e.target.value as ByteOrder)}>
              <option value="lohi">LoHi (Little-Endian)</option>
              <option value="hilo">HiLo (Big-Endian)</option>
            </select>
            <input value={startHex} onChange={(e) => setStartHex(e.target.value)} placeholder="Start (0x...)" />
            <input value={endHex} onChange={(e) => setEndHex(e.target.value)} placeholder="End (0x...)" />
            <input value={csHex} onChange={(e) => setCsHex(e.target.value)} placeholder="CS Addr (0x...)" />
            <select value={complement} onChange={(e) => setComplement(e.target.value as typeof complement)}>
              <option value="none">Прямая</option>
              <option value="ones">Инверсия (~X)</option>
              <option value="twos">Доп. код (-X)</option>
            </select>
            <button type="submit" className="btn-primary">
              Добавить
            </button>
          </form>
        </details>
      </div>
    </div>
  );
};

