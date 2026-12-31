export default {
  plugins: [{
    name: "Quickstart shell wrapping",
    hooks: {
      preprocessMetadata({ codeBlock }) {
        if (codeBlock.language === "sh" && codeBlock.parentDocument?.sourceFilePath?.endsWith("quickstart.mdx")) {
          codeBlock.props.wrap = true;
        }
      },
    },
  }],
};
