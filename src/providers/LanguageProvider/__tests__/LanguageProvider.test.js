import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import { FormattedMessage, injectIntl } from 'react-intl';
import { Provider } from 'react-redux';
import { combineReducers, createStore } from 'redux';

import ConnectedLanguageProvider, {
  LanguageProvider
} from '../LanguageProvider.container';
import languageProviderReducer from '../LanguageProvider.reducer';
import notificationsReducer from '../../../components/Notifications/Notifications.reducer';
import speechProviderReducer from '../../SpeechProvider/SpeechProvider.reducer';
import { DEFAULT_LANG } from '../../../components/App/App.constants';
import Tile from '../../../components/Board/Tile';
import { DEFAULT_BOARDS, resolveTileLabel } from '../../../helpers';
import * as i18n from '../../../i18n';

function renderLanguageProvider(props) {
  render(
    <LanguageProvider
      lang="es-ES"
      changeLang={jest.fn()}
      showNotification={jest.fn()}
      {...props}
    >
      <FormattedMessage id="cboard.components.Board.boardIsEmpty" />
    </LanguageProvider>
  );
}

describe('LanguageProvider', () => {
  afterEach(() => jest.restoreAllMocks());

  it.each([
    ['en-US', 'cboard.symbol.yes', 'yes'],
    ['en-US', 'cboard.symbol.body', 'body'],
    ['en-US', 'symbol.foodEggs.boiledEgg', 'boiled egg'],
    ['en-US', 'symbol.foodPoultry.poultry', 'poultry'],
    ['zh-CN', 'cboard.symbol.yes', '是的'],
    ['zh-CN', 'cboard.symbol.body', '身体'],
    ['zh-CN', 'cboard.symbol.position', '方位'],
    ['zh-CN', 'symbol.healthcareBodyParts.back', '背部'],
    ['zh-CN', 'symbol.healthcareBodyParts.thumb', '拇指'],
    ['zh-CN', 'symbol.healthcareBodyParts.toeNail', '脚趾甲'],
    ['zh-CN', 'symbol.foodEggs.boiledEgg', '水煮蛋'],
    ['zh-CN', 'symbol.foodPoultry.poultry', '禽肉'],
    ['zh-CN', 'symbol.foodVegetablesAndSalads.vegetables', '蔬菜'],
    ['zh-CN', 'symbol.foodIngredients.tomatoSauce', '番茄酱'],
    ['zh-CN', 'symbol.foodMealsAndSnacks.sandwich', '三明治'],
    ['zh-CN', 'symbol.foodPastasAndRice.noodles', '面条'],
    ['zh-CN', 'cboard.symbol.iDislike', '我不喜欢'],
    ['zh-CN', 'symbol.foodMealsAndSnacks.soup', '汤'],
    ['zh-CN', 'symbol.foodMealsAndSnacks.carrotSoup', '胡萝卜汤'],
    ['zh-CN', 'symbol.foodMealsAndSnacks.chickenSoup', '鸡汤'],
    ['zh-CN', 'symbol.foodMealsAndSnacks.mushroomSoup', '蘑菇汤'],
    ['zh-CN', 'symbol.foodMealsAndSnacks.onionSoup', '洋葱汤'],
    ['zh-CN', 'symbol.foodMealsAndSnacks.peaSoup', '豌豆汤'],
    ['zh-CN', 'symbol.foodMealsAndSnacks.vegetableSoup', '蔬菜汤']
  ])(
    'names a built-in tile from the %s locale default export for %s',
    async (lang, labelKey, label) => {
      const { default: messages } = await i18n.importTranslation(lang);
      // Jest also exposes the dotted JSON keys as named exports. Vite does not.
      jest
        .spyOn(i18n, 'importTranslation')
        .mockResolvedValueOnce({ default: messages });
      const tile = DEFAULT_BOARDS.advanced
        .flatMap((board) => board.tiles)
        .find((item) => item.labelKey === labelKey);
      const LocalizedTile = injectIntl(({ intl }) => (
        <Tile>{resolveTileLabel(tile, intl)}</Tile>
      ));

      render(
        <LanguageProvider lang={lang}>
          <LocalizedTile />
        </LanguageProvider>
      );

      expect(
        await screen.findByRole('button', { name: label })
      ).toHaveTextContent(label);
    }
  );

  it('renders its children in the active language', async () => {
    renderLanguageProvider();

    expect(
      await screen.findByText('Este tablero está vacío')
    ).toBeInTheDocument();
  });

  it.each(['success', 'failure'])(
    'ignores a late translation %s after the active language changes',
    async (result) => {
      const english = await i18n.importTranslation('en-US');
      let finish;
      const first = new Promise((resolve, reject) => {
        finish = () =>
          result === 'success'
            ? resolve(english)
            : reject(new Error('missing'));
      });
      jest.spyOn(i18n, 'importTranslation').mockReturnValueOnce(first);
      const changeLang = jest.fn();
      const showNotification = jest.fn();
      const provider = (lang) => (
        <LanguageProvider
          lang={lang}
          changeLang={changeLang}
          showNotification={showNotification}
        >
          <FormattedMessage id="cboard.symbol.yes" />
        </LanguageProvider>
      );
      const { rerender } = render(provider('en-US'));
      rerender(provider('zh-CN'));
      expect(await screen.findByText('是的')).toBeInTheDocument();

      await act(async () => finish());

      expect(screen.getByText('是的')).toBeInTheDocument();
      expect(changeLang).not.toHaveBeenCalled();
      expect(showNotification).not.toHaveBeenCalled();
    }
  );

  it('switches to the default language when a translation is missing', async () => {
    const changeLang = jest.fn();
    const showNotification = jest.fn();
    renderLanguageProvider({ lang: 'xx-XX', changeLang, showNotification });

    await waitFor(() => expect(changeLang).toHaveBeenCalledWith(DEFAULT_LANG));
    expect(showNotification).toHaveBeenCalledTimes(1);
  });

  it('falls back to the default language and keeps stored language lists when speech lacks it', async () => {
    const speechLangs = ['es-ES', 'fr-CA', 'pt-BR'];
    const store = createStore(
      combineReducers({
        language: languageProviderReducer,
        notification: notificationsReducer,
        speech: speechProviderReducer
      }),
      {
        language: {
          ...languageProviderReducer(undefined, {}),
          lang: 'xx-XX',
          langs: ['es-ES', 'pt-BR'],
          localLangs: ['es-ES']
        },
        speech: {
          ...speechProviderReducer(undefined, {}),
          langs: speechLangs
        }
      }
    );

    render(
      <Provider store={store}>
        <ConnectedLanguageProvider>
          <FormattedMessage id="cboard.components.Board.boardIsEmpty" />
        </ConnectedLanguageProvider>
      </Provider>
    );

    expect(await screen.findByText('This board is empty')).toBeInTheDocument();
    const { language, notification, speech } = store.getState();
    expect(language.lang).toBe(DEFAULT_LANG);
    expect(notification.open).toBe(true);
    expect(language.langs).toEqual(['es-ES', 'pt-BR']);
    expect(language.localLangs).toEqual(['es-ES']);
    expect(speech.langs).toEqual(['es-ES', 'fr-CA', 'pt-BR']);
  });
});
