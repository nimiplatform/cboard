import React, { Component } from 'react';
import PropTypes from 'prop-types';
import { connect } from 'react-redux';
import { IntlProvider } from 'react-intl';

import { DEFAULT_LANG } from '../../components/App/App.constants';
import { changeLang } from './LanguageProvider.actions';
import { showNotification } from '../../components/Notifications/Notifications.actions';
import { importTranslation } from '../../i18n';

export class LanguageProvider extends Component {
  static propTypes = {
    /**
     * Active language
     */
    lang: PropTypes.string.isRequired,
    children: PropTypes.node.isRequired
  };

  state = {
    messages: null
  };

  componentDidMount() {
    const { lang } = this.props;

    if (lang) {
      this.fetchMessages(lang);
    } else {
      this.fetchMessages(DEFAULT_LANG);
    }
  }

  componentDidUpdate(prevProps) {
    if (prevProps.lang !== this.props.lang) {
      this.fetchMessages(this.props.lang);
    }
  }

  componentWillUnmount() {
    this.pendingTranslation = null;
  }

  fetchMessages(lang) {
    const { changeLang, showNotification } = this.props;

    // Voice discovery can change the language while the first import is pending.
    this.setState({ messages: null });

    const request = importTranslation(lang);
    this.pendingTranslation = request;
    request
      .then(({ default: messages }) => {
        if (request !== this.pendingTranslation) return;
        this.setState({ messages });
      })
      .catch(() => {
        if (request !== this.pendingTranslation) return;
        changeLang(DEFAULT_LANG);
        showNotification(`A ${lang} translation was not found!.
          Go to Settings if you want to change language.`);
      });
  }

  render() {
    const { lang, children } = this.props;

    const locale = lang.slice(0, 2);

    if (!this.state.messages) {
      return null;
    }

    return (
      <IntlProvider locale={locale} key={locale} messages={this.state.messages}>
        {React.Children.only(children)}
      </IntlProvider>
    );
  }
}

const mapStateToProps = (state) => ({
  lang: state.language.lang
});

const mapDispatchToProps = {
  changeLang,
  showNotification
};

export default connect(mapStateToProps, mapDispatchToProps)(LanguageProvider);
