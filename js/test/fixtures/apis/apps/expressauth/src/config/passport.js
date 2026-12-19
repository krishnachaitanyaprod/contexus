const { Strategy: JwtStrategy, ExtractJwt } = require('passport-jwt');

const jwtVerify = async (payload, done) => {
  if (payload.type !== 'access') {
    throw new Error('Invalid token type');
  }
  done(null, { id: payload.sub, secret: process.env.JWT_ROTATION });
};

const jwtStrategy = new JwtStrategy({ secretOrKey: process.env.JWT_SECRET, jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken() }, jwtVerify);

module.exports = { jwtStrategy };
