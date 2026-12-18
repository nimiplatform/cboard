import React, { useEffect, useRef, useState } from 'react';
import { connect } from 'react-redux';
import Button from '@material-ui/core/Button';
import Chip from '@material-ui/core/Chip';
import CircularProgress from '@material-ui/core/CircularProgress';
import IconButton from '@material-ui/core/IconButton';
import Tooltip from '@material-ui/core/Tooltip';
import Typography from '@material-ui/core/Typography';
import AutoAwesomeIcon from '@material-ui/icons/Flare';
import VolumeUpIcon from '@material-ui/icons/VolumeUp';
import BookmarkBorderIcon from '@material-ui/icons/BookmarkBorder';
import CloseIcon from '@material-ui/icons/Close';
import StopIcon from '@material-ui/icons/Stop';

import { speak } from '../../providers/SpeechProvider/SpeechProvider.actions';
import { showNotification } from '../../components/Notifications/Notifications.actions';
import { expandPictogramSentence, type SentenceTone } from '../ai-composer';
import {
  addSavedPhrase,
  getNimiSessionState,
  setSentenceTone,
  subscribeNimiSessionState
} from '../session-store';

interface OutputSymbol {
  label?: string;
  vocalization?: string;
}

const TONES: readonly { value: SentenceTone; label: string }[] = [
  { value: 'natural', label: 'Natural' },
  { value: 'polite', label: 'Polite' },
  { value: 'child-friendly', label: 'Simple' },
  { value: 'urgent', label: 'Urgent' }
];

/**
 * Compact AI Natural Sentence Expander bar shown beneath Cboard's pictogram
 * output strip whenever symbols are selected. Uses Nimi's required `composer`
 * (`text.generate`) slot on demand via `requireNimiRuntime`.
 */
interface NimiExpandBarProps {
  readonly dispatch: (action: unknown) => unknown;
  readonly output: OutputSymbol[];
  readonly language: string;
}

export const NimiExpandBarComponent: React.FC<NimiExpandBarProps> = ({
  dispatch,
  output,
  language
}) => {
  const [sessionState, setSessionState] = useState(getNimiSessionState);
  const [expandedText, setExpandedText] = useState('');
  const [isExpanding, setIsExpanding] = useState(false);
  const [errorText, setErrorText] = useState('');
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return subscribeNimiSessionState(() => {
      setSessionState(getNimiSessionState());
    });
  }, []);

  useEffect(() => {
    if (output.length === 0) {
      abortRef.current?.abort();
      setExpandedText('');
      setErrorText('');
      setIsExpanding(false);
    }
  }, [output.length]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  if (output.length === 0) {
    return null;
  }

  const tokens = output
    .map((item) => (item.vocalization || item.label || '').trim())
    .filter((v) => v.length > 0);

  const handleExpand = async () => {
    if (tokens.length === 0) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setIsExpanding(true);
    setErrorText('');
    setExpandedText('');

    const result = await expandPictogramSentence({
      tokens,
      language,
      tone: sessionState.sentenceTone,
      onDelta: (partial) => setExpandedText(partial),
      signal: controller.signal
    });

    setIsExpanding(false);

    if (result.status === 'completed') {
      setExpandedText(result.text);
    } else if (result.status === 'connection-required') {
      // Nimi Center drawer handles connection/slot guidance cleanly; no redundant error toast.
      setErrorText('');
    } else if (result.status === 'error') {
      setErrorText(result.message);
    }
  };

  const handleCancel = () => {
    abortRef.current?.abort();
    setIsExpanding(false);
  };

  const handleSpeakExpanded = () => {
    if (!expandedText.trim()) return;
    dispatch(speak(expandedText.trim()) as never);
  };

  const handleSavePhrase = () => {
    const toSave = expandedText.trim() || tokens.join(' ');
    if (!toSave) return;
    addSavedPhrase(toSave, language);
    dispatch(showNotification('Saved phrase for quick reuse.'));
  };

  return (
    <div
      data-testid="nimi-expand-bar"
      style={{
        position: 'relative',
        zIndex: 2,
        flexShrink: 0,
        display: 'flex',
        flexDirection: 'column',
        gap: 6,
        padding: '6px 12px',
        background: '#f3effb',
        borderBottom: '1px solid rgba(49, 27, 146, 0.18)'
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 8
        }}
      >
        {isExpanding ? (
          <Button
            size="small"
            variant="outlined"
            color="secondary"
            startIcon={<StopIcon />}
            onClick={handleCancel}
          >
            Cancel
          </Button>
        ) : (
          <Button
            size="small"
            variant="contained"
            color="primary"
            startIcon={<AutoAwesomeIcon />}
            onClick={handleExpand}
            data-testid="nimi-expand-sentence-btn"
          >
            AI Expand Sentence
          </Button>
        )}

        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
          {TONES.map((tone) => (
            <Chip
              key={tone.value}
              size="small"
              label={tone.label}
              clickable
              color={
                sessionState.sentenceTone === tone.value ? 'primary' : 'default'
              }
              variant={
                sessionState.sentenceTone === tone.value
                  ? 'default'
                  : 'outlined'
              }
              onClick={() => setSentenceTone(tone.value)}
            />
          ))}
        </div>

        <div
          style={{
            marginLeft: 'auto',
            display: 'flex',
            alignItems: 'center',
            gap: 6
          }}
        >
          <Tooltip title="Save phrase for quick reuse">
            <IconButton
              size="small"
              aria-label="Save phrase"
              onClick={handleSavePhrase}
            >
              <BookmarkBorderIcon fontSize="small" />
            </IconButton>
          </Tooltip>
        </div>
      </div>

      {(expandedText || isExpanding || errorText) && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            padding: '6px 10px',
            borderRadius: 8,
            background: '#ffffff',
            border: '1px solid rgba(49, 27, 146, 0.22)'
          }}
        >
          {isExpanding && <CircularProgress size={18} />}
          <Typography
            variant="subtitle1"
            style={{
              flex: 1,
              color: errorText ? '#c62828' : '#1a1a1a',
              fontWeight: 500
            }}
            data-testid="nimi-expanded-sentence-text"
          >
            {errorText || expandedText || 'Expanding pictogram sequence...'}
          </Typography>
          {expandedText && !isExpanding && (
            <Button
              size="small"
              variant="contained"
              color="secondary"
              startIcon={<VolumeUpIcon />}
              onClick={handleSpeakExpanded}
              data-testid="nimi-speak-expanded-btn"
            >
              Speak
            </Button>
          )}
          {!isExpanding && (
            <IconButton
              size="small"
              aria-label="Dismiss expanded sentence"
              onClick={() => {
                setExpandedText('');
                setErrorText('');
              }}
            >
              <CloseIcon fontSize="small" />
            </IconButton>
          )}
        </div>
      )}
    </div>
  );
};

const mapStateToProps = (state: {
  board?: { output?: OutputSymbol[] };
  language?: { lang?: string };
}) => ({
  output: state?.board?.output ?? [],
  language: state?.language?.lang ?? 'en-US'
});

export const NimiExpandBar = connect(mapStateToProps)(NimiExpandBarComponent);

export default NimiExpandBar;
