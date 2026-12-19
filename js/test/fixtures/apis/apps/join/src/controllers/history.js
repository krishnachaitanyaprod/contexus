const { MongoDBSaver } = require('@langchain/langgraph-checkpoint-mongodb');

const checkpointer = new MongoDBSaver({});

exports.purgeJoinerHistory = async (id) => {
  await checkpointer.deleteThread(id);
};
