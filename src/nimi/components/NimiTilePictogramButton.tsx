import React, { useEffect, useRef, useState } from 'react';
import Button from '@material-ui/core/Button';
import CircularProgress from '@material-ui/core/CircularProgress';
import Typography from '@material-ui/core/Typography';
import BrushIcon from '@material-ui/icons/Brush';
import StopIcon from '@material-ui/icons/Stop';

import { generateCustomPictogram } from '../ai-pictogram';

export interface NimiTilePictogramButtonProps {
  readonly label: string;
  readonly onGenerated: (blob: Blob, fileName: string) => void;
}

/**
 * Optional caregiver custom pictogram generator mounted inside Cboard's
 * TileEditor using Nimi's `pictogram` (`image.generate`) slot.
 */
export const NimiTilePictogramButton: React.FC<NimiTilePictogramButtonProps> = ({
  label,
  onGenerated
}) => {
  const [isGenerating, setIsGenerating] = useState(false);
  const [errorText, setErrorText] = useState('');
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const handleGenerate = async () => {
    const trimmed = (label || '').trim();
    if (!trimmed) {
      setErrorText('Enter a tile label first.');
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setIsGenerating(true);
    setErrorText('');

    const result = await generateCustomPictogram({
      label: trimmed,
      signal: controller.signal
    });

    setIsGenerating(false);

    if (result.status === 'completed') {
      const safeName =
        trimmed.toLowerCase().replace(/[^a-z0-9]+/g, '_') || 'pictogram';
      onGenerated(result.blob, `${safeName}.png`);
    } else if (result.status === 'connection-required') {
      setErrorText('');
    } else if (result.status === 'error') {
      setErrorText(result.message);
    }
  };

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 6,
        marginTop: 8
      }}
    >
      {isGenerating ? (
        <Button
          variant="outlined"
          color="secondary"
          size="small"
          startIcon={<StopIcon />}
          onClick={() => abortRef.current?.abort()}
        >
          Cancel AI Icon
        </Button>
      ) : (
        <Button
          variant="outlined"
          color="primary"
          size="small"
          startIcon={
            isGenerating ? <CircularProgress size={14} /> : <BrushIcon />
          }
          onClick={handleGenerate}
          data-testid="nimi-tile-generate-pictogram-btn"
        >
          Generate AI Pictogram
        </Button>
      )}
      <nimi-model-pill slot-id="pictogram"></nimi-model-pill>
      {errorText && (
        <Typography variant="caption" style={{ color: '#c62828' }}>
          {errorText}
        </Typography>
      )}
    </div>
  );
};

export default NimiTilePictogramButton;
