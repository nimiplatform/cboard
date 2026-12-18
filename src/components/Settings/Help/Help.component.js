import React from 'react';
import PropTypes from 'prop-types';
import { FormattedMessage } from 'react-intl';
import ReactMarkdown from 'react-markdown';
import { connect } from 'react-redux';
import Paper from '@material-ui/core/Paper';

import FullScreenDialog from '../../UI/FullScreenDialog';
import { isCordova } from '../../../cordova-util';
import messages from '../Settings.messages';
import './Help.css';

const helpMarkdownModules = import.meta.glob('../../../translations/help/*.md', {
  query: '?raw',
  import: 'default'
});

const propTypes = {
  history: PropTypes.object.isRequired,
  onClose: PropTypes.func
};

class Help extends React.Component {
  constructor(props) {
    super(props);

    this.state = {
      markdown: ''
    };
  }

  componentDidMount() {
    const langKey = `../../../translations/help/${this.props.language.lang}.md`;
    const fallbackKey = '../../../translations/help/en-US.md';
    const loader = helpMarkdownModules[langKey] || helpMarkdownModules[fallbackKey];
    if (loader) {
      loader()
        .then((text) => {
          const normalized =
            typeof text === 'string'
              ? text.replace(/\/images/gi, './images')
              : '';
          this.setState({ markdown: normalized });
        })
        .catch(() => {
          this.setState({ markdown: '' });
        });
    }
  }

  formatTextForCordova(text) {
    //remove table of content
    const searchTerm = '##';
    const indexOfFirst = text.indexOf(searchTerm);
    const tableOfContents = text.substring(
      indexOfFirst,
      text.indexOf(searchTerm, indexOfFirst + 1)
    );
    const textNoTableOfContents = text.replace(tableOfContents, '');
    //update path for images
    const searchRegExp = /\/images/gi;
    const replaceWith = './images';
    return textNoTableOfContents.replace(searchRegExp, replaceWith);
  }

  componentDidUpdate() {
    let hash = window.location.hash.replace('#', '');
    if (hash) {
      let node = window.document.getElementsByName(hash)[0];
      if (node) {
        node.scrollIntoView();
      }
    }
  }

  render() {
    return (
      <FullScreenDialog
        open
        title={<FormattedMessage {...messages.userHelp} />}
        onClose={this.props.history.goBack}
      >
        <Paper aria-label="user-help" className="Help">
          <ReactMarkdown source={this.state.markdown} escapeHtml={false} />
        </Paper>
      </FullScreenDialog>
    );
  }
}

const mapStateToProps = (state) => ({
  language: state.language
});

const mapDispatchToProps = {};

Help.propTypes = propTypes;

export default connect(mapStateToProps, mapDispatchToProps)(Help);
